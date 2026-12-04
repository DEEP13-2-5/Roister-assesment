import { FatalError } from "workflow";
import { start } from "workflow/api";
import { ensureSchema, pool } from "@/lib/db";
import {
  cleanCompanyName,
  cleanPersonName,
  isDomainMatch,
  isPersonalEmail,
} from "@/lib/cleaning";
import { evaluateCompanyFitBatch, evaluateTitleFitBatch } from "@/lib/llm";

const BATCHES_PER_RUN = 75;

type CampaignBatchResult = {
  done: boolean;
  stage:
    | "company_fit"
    | "title_fit"
    | "post_fit"
    | "completed"
    | "paused"
    | "superseded";
};

async function getRunState(
  campaignId: number,
  processingRunId: string
): Promise<"processing" | "paused" | "superseded"> {
  const result = await pool.query(
    `SELECT status, processing_run_id
     FROM campaigns
     WHERE id = $1`,
    [campaignId]
  );
  const campaign = result.rows[0];
  if (!campaign || campaign.processing_run_id !== processingRunId) {
    return "superseded";
  }
  if (campaign.status === "paused") return "paused";
  return campaign.status === "processing" ? "processing" : "superseded";
}

async function syncCampaignCounts(
  campaignId: number,
  processingRunId: string,
  status?: "processing" | "paused" | "completed"
): Promise<boolean> {
  const aggRes = await pool.query(
    `SELECT
       COUNT(*) FILTER (WHERE company_fit = 'fit') AS company_fit_count,
       COUNT(*) FILTER (WHERE company_fit = 'no_fit') AS company_no_fit_count,
       COUNT(*) FILTER (WHERE title_fit = 'fit') AS title_fit_count,
       COUNT(*) FILTER (WHERE title_fit = 'no_fit') AS title_no_fit_count,
       COUNT(*) FILTER (WHERE drop_reason = 'personal_email') AS dropped_personal_email,
       COUNT(*) FILTER (WHERE drop_reason = 'domain_mismatch') AS dropped_domain_mismatch,
       COUNT(*) FILTER (WHERE is_qualified = TRUE) AS final_qualified_count
     FROM leads
     WHERE campaign_id = $1`,
    [campaignId]
  );

  const counts = aggRes.rows[0];
  const result = await pool.query(
    `UPDATE campaigns
     SET company_fit_count = $2,
         company_no_fit_count = $3,
         title_fit_count = $4,
         title_no_fit_count = $5,
         dropped_personal_email = $6,
         dropped_domain_mismatch = $7,
         final_qualified_count = $8,
         status = COALESCE($9::text, status),
         processing_run_id = CASE WHEN $9::text IN ('paused', 'completed') THEN NULL ELSE processing_run_id END,
         workflow_run_id = CASE WHEN $9::text IN ('paused', 'completed') THEN NULL ELSE workflow_run_id END,
         error_message = NULL,
         updated_at = NOW()
     WHERE id = $1 AND processing_run_id = $10
       AND (
         $9::text IS NULL
         OR ($9::text IN ('processing', 'completed') AND status = 'processing')
         OR ($9::text = 'paused' AND status = 'paused')
       )
     RETURNING id`,
    [
      campaignId,
      Number(counts.company_fit_count || 0),
      Number(counts.company_no_fit_count || 0),
      Number(counts.title_fit_count || 0),
      Number(counts.title_no_fit_count || 0),
      Number(counts.dropped_personal_email || 0),
      Number(counts.dropped_domain_mismatch || 0),
      Number(counts.final_qualified_count || 0),
      status ?? null,
      processingRunId,
    ]
  );

  return result.rowCount === 1;
}

async function resolveAfterSyncFailure(
  campaignId: number,
  processingRunId: string,
  stage: CampaignBatchResult["stage"]
): Promise<CampaignBatchResult> {
  const state = await getRunState(campaignId, processingRunId);
  if (state === "paused") {
    const updated = await syncCampaignCounts(
      campaignId,
      processingRunId,
      "paused"
    );
    if (updated) return { done: true, stage: "paused" };
    if ((await getRunState(campaignId, processingRunId)) === "processing") {
      return { done: false, stage };
    }
    return { done: true, stage: "superseded" };
  }
  if (state === "processing") return { done: false, stage };
  return { done: true, stage: "superseded" };
}

function throwRateLimitAsFatal(error: unknown): never {
  if (error instanceof Error && /\(429\)/.test(error.message)) {
    throw new FatalError(error.message);
  }
  throw error;
}

async function processCampaignBatch(
  campaignId: number,
  processingRunId: string
): Promise<CampaignBatchResult> {
  "use step";

  await ensureSchema();
  const state = await getRunState(campaignId, processingRunId);
  if (state === "superseded") return { done: true, stage: "superseded" };
  if (state === "paused") {
    const updated = await syncCampaignCounts(
      campaignId,
      processingRunId,
      "paused"
    );
    return updated
      ? { done: true, stage: "paused" }
      : resolveAfterSyncFailure(campaignId, processingRunId, "company_fit");
  }

  const campaignRes = await pool.query(
    `SELECT company_fit_prompt, title_fit_prompt, icp_text
     FROM campaigns
     WHERE id = $1 AND processing_run_id = $2 AND status = 'processing'`,
    [campaignId, processingRunId]
  );
  const campaign = campaignRes.rows[0];
  if (!campaign) return { done: true, stage: "superseded" };

  const pendingCompaniesRes = await pool.query(
    `SELECT DISTINCT ON (comp_key)
       COALESCE(NULLIF(LOWER(TRIM(company_domain)), ''), NULLIF(LOWER(TRIM(raw_company_name)), ''), 'id-' || id::text) AS comp_key,
       raw_company_name,
       company_domain,
       company_industry,
       company_size,
       company_location,
       company_description
     FROM leads
     WHERE campaign_id = $1 AND company_fit = 'pending'
     ORDER BY comp_key, id
     LIMIT 1`,
    [campaignId]
  );

  if (pendingCompaniesRes.rows.length > 0) {
    const candidates = pendingCompaniesRes.rows.map((row) => ({
      key: row.comp_key as string,
      name: row.raw_company_name as string,
      domain: row.company_domain as string,
      industry: row.company_industry as string,
      size: row.company_size as string,
      location: row.company_location as string,
      description: row.company_description as string,
    }));

    let decisions: Awaited<ReturnType<typeof evaluateCompanyFitBatch>>;
    try {
      decisions = await evaluateCompanyFitBatch(
        campaign.company_fit_prompt,
        campaign.icp_text,
        candidates
      );
    } catch (error) {
      throwRateLimitAsFatal(error);
    }

    const stateAfterLlm = await getRunState(campaignId, processingRunId);
    if (stateAfterLlm === "paused") {
      const updated = await syncCampaignCounts(
        campaignId,
        processingRunId,
        "paused"
      );
      return updated
        ? { done: true, stage: "paused" }
        : resolveAfterSyncFailure(campaignId, processingRunId, "company_fit");
    }
    if (stateAfterLlm === "superseded") {
      return { done: true, stage: "superseded" };
    }

    const keys: string[] = [];
    const fits: string[] = [];
    const reasons: string[] = [];
    for (const [key, decision] of decisions.entries()) {
      keys.push(key);
      fits.push(decision.fit);
      reasons.push(decision.reason);
    }

    await pool.query(
      `UPDATE leads AS l
       SET company_fit = v.fit,
           company_fit_reason = v.reason,
           title_fit = CASE WHEN v.fit = 'no_fit' THEN 'skipped' ELSE l.title_fit END
       FROM UNNEST($2::text[], $3::text[], $4::text[]) AS v(comp_key, fit, reason)
       WHERE l.campaign_id = $1
         AND l.company_fit = 'pending'
         AND COALESCE(NULLIF(LOWER(TRIM(l.company_domain)), ''), NULLIF(LOWER(TRIM(l.raw_company_name)), ''), 'id-' || l.id::text) = v.comp_key
         AND EXISTS (
           SELECT 1 FROM campaigns c
           WHERE c.id = l.campaign_id
             AND c.processing_run_id = $5
             AND c.status = 'processing'
         )`,
      [campaignId, keys, fits, reasons, processingRunId]
    );

    const updated = await syncCampaignCounts(
      campaignId,
      processingRunId,
      "processing"
    );
    return updated
      ? { done: false, stage: "company_fit" }
      : resolveAfterSyncFailure(campaignId, processingRunId, "company_fit");
  }

  const pendingTitlesRes = await pool.query(
    `SELECT DISTINCT ON (title_key)
       COALESCE(NULLIF(LOWER(TRIM(job_title)), ''), '__blank__') AS title_key,
       job_title
     FROM leads
     WHERE campaign_id = $1 AND company_fit = 'fit' AND title_fit = 'pending'
     ORDER BY title_key, id
     LIMIT 1`,
    [campaignId]
  );

  if (pendingTitlesRes.rows.length > 0) {
    const candidates = pendingTitlesRes.rows.map((row) => ({
      key: row.title_key as string,
      title: (row.job_title as string) || "(No title provided)",
    }));

    let decisions: Awaited<ReturnType<typeof evaluateTitleFitBatch>>;
    try {
      decisions = await evaluateTitleFitBatch(
        campaign.title_fit_prompt,
        campaign.icp_text,
        candidates
      );
    } catch (error) {
      throwRateLimitAsFatal(error);
    }

    const stateAfterLlm = await getRunState(campaignId, processingRunId);
    if (stateAfterLlm === "paused") {
      const updated = await syncCampaignCounts(
        campaignId,
        processingRunId,
        "paused"
      );
      return updated
        ? { done: true, stage: "paused" }
        : resolveAfterSyncFailure(campaignId, processingRunId, "title_fit");
    }
    if (stateAfterLlm === "superseded") {
      return { done: true, stage: "superseded" };
    }

    const keys: string[] = [];
    const fits: string[] = [];
    const reasons: string[] = [];
    for (const [key, decision] of decisions.entries()) {
      keys.push(key);
      fits.push(decision.fit);
      reasons.push(decision.reason);
    }

    await pool.query(
      `UPDATE leads AS l
       SET title_fit = v.fit,
           title_fit_reason = v.reason
       FROM UNNEST($2::text[], $3::text[], $4::text[]) AS v(title_key, fit, reason)
       WHERE l.campaign_id = $1
         AND l.company_fit = 'fit'
         AND l.title_fit = 'pending'
         AND COALESCE(NULLIF(LOWER(TRIM(l.job_title)), ''), '__blank__') = v.title_key
         AND EXISTS (
           SELECT 1 FROM campaigns c
           WHERE c.id = l.campaign_id
             AND c.processing_run_id = $5
             AND c.status = 'processing'
         )`,
      [campaignId, keys, fits, reasons, processingRunId]
    );

    const updated = await syncCampaignCounts(
      campaignId,
      processingRunId,
      "processing"
    );
    return updated
      ? { done: false, stage: "title_fit" }
      : resolveAfterSyncFailure(campaignId, processingRunId, "title_fit");
  }

  const postFitRes = await pool.query(
    `SELECT id, email, company_domain, raw_first_name, raw_last_name, raw_company_name
     FROM leads
     WHERE campaign_id = $1
       AND company_fit = 'fit'
       AND title_fit = 'fit'
       AND post_fit_checked = FALSE
     ORDER BY id
     LIMIT 5`,
    [campaignId]
  );

  if (postFitRes.rows.length > 0) {
    const ids: number[] = [];
    const cleanedFirstNames: string[] = [];
    const cleanedLastNames: string[] = [];
    const cleanedCompanyNames: string[] = [];
    const dropReasons: (string | null)[] = [];
    const qualifiedFlags: boolean[] = [];

    for (const row of postFitRes.rows) {
      ids.push(row.id);
      cleanedFirstNames.push(cleanPersonName(row.raw_first_name));
      cleanedLastNames.push(cleanPersonName(row.raw_last_name));
      cleanedCompanyNames.push(cleanCompanyName(row.raw_company_name));

      if (isPersonalEmail(row.email, row.company_domain)) {
        dropReasons.push("personal_email");
        qualifiedFlags.push(false);
      } else if (!isDomainMatch(row.email, row.company_domain)) {
        dropReasons.push("domain_mismatch");
        qualifiedFlags.push(false);
      } else {
        dropReasons.push(null);
        qualifiedFlags.push(true);
      }
    }

    await pool.query(
      `UPDATE leads AS l
       SET cleaned_first_name = v.cfn,
           cleaned_last_name = v.cln,
           cleaned_company_name = v.ccn,
           drop_reason = v.dr,
           is_qualified = v.iq,
           post_fit_checked = TRUE
       FROM UNNEST(
         $1::int[], $2::text[], $3::text[], $4::text[], $5::text[], $6::boolean[]
       ) AS v(id, cfn, cln, ccn, dr, iq)
       WHERE l.id = v.id
         AND EXISTS (
           SELECT 1 FROM campaigns c
           WHERE c.id = l.campaign_id
             AND c.processing_run_id = $7
             AND c.status = 'processing'
         )`,
      [
        ids,
        cleanedFirstNames,
        cleanedLastNames,
        cleanedCompanyNames,
        dropReasons,
        qualifiedFlags,
        processingRunId,
      ]
    );

    const remainingRes = await pool.query(
      `SELECT COUNT(*) AS cnt
       FROM leads
       WHERE campaign_id = $1
         AND company_fit = 'fit'
         AND title_fit = 'fit'
         AND post_fit_checked = FALSE`,
      [campaignId]
    );
    const hasMore = Number(remainingRes.rows[0].cnt) > 0;
    const updated = await syncCampaignCounts(
      campaignId,
      processingRunId,
      hasMore ? "processing" : "completed"
    );
    if (updated) {
      return {
        done: !hasMore,
        stage: hasMore ? "post_fit" : "completed",
      };
    }
    return resolveAfterSyncFailure(
      campaignId,
      processingRunId,
      hasMore ? "post_fit" : "completed"
    );
  }

  const updated = await syncCampaignCounts(
    campaignId,
    processingRunId,
    "completed"
  );
  return updated
    ? { done: true, stage: "completed" }
    : resolveAfterSyncFailure(campaignId, processingRunId, "completed");
}

async function markCampaignFailed(
  campaignId: number,
  processingRunId: string,
  message: string
) {
  "use step";

  await ensureSchema();
  await pool.query(
    `UPDATE campaigns
     SET status = 'failed',
         error_message = $3,
         processing_run_id = NULL,
         workflow_run_id = NULL,
         updated_at = NOW()
     WHERE id = $1 AND processing_run_id = $2`,
    [campaignId, processingRunId, message]
  );
}

async function updateCurrentWorkflowRun(
  campaignId: number,
  processingRunId: string,
  workflowRunId: string
) {
  "use step";

  await ensureSchema();
  await pool.query(
    `UPDATE campaigns
     SET workflow_run_id = $3, updated_at = NOW()
     WHERE id = $1
       AND processing_run_id = $2
       AND status = 'processing'`,
    [campaignId, processingRunId, workflowRunId]
  );
}

export async function processCampaignWorkflow(
  campaignId: number,
  processingRunId: string,
  segment = 0
): Promise<{ status: string; runId?: string }> {
  "use workflow";

  try {
    for (let batch = 0; batch < BATCHES_PER_RUN; batch++) {
      const result = await processCampaignBatch(campaignId, processingRunId);
      if (result.done) return { status: result.stage };
    }

    const nextSegment = segment + 1;
    const nextRun = await start(
      processCampaignWorkflow,
      [campaignId, processingRunId, nextSegment],
      {
        hook: {
          token: `campaign:${campaignId}:${processingRunId}:${nextSegment}`,
        },
      }
    );
    await updateCurrentWorkflowRun(
      campaignId,
      processingRunId,
      nextRun.runId
    );
    return { status: "continued", runId: nextRun.runId };
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Campaign processing failed";
    await markCampaignFailed(campaignId, processingRunId, message);
    throw error;
  }
}
