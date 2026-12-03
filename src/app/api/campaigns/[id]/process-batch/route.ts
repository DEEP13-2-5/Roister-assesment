import { NextRequest, NextResponse } from "next/server";
import { ensureSchema, pool } from "@/lib/db";
import {
  cleanCompanyName,
  cleanPersonName,
  isDomainMatch,
  isPersonalEmail,
} from "@/lib/cleaning";
import { evaluateCompanyFitBatch, evaluateTitleFitBatch } from "@/lib/llm";

export const maxDuration = 60;

async function syncCampaignCounts(campaignId: number, status?: string) {
  const aggRes = await pool.query(
    `SELECT
       COUNT(*) FILTER (WHERE company_fit = 'fit') AS company_fit_count,
       COUNT(*) FILTER (WHERE company_fit = 'no_fit') AS company_no_fit_count,
       COUNT(*) FILTER (WHERE title_fit = 'fit') AS title_fit_count,
       COUNT(*) FILTER (WHERE title_fit = 'no_fit') AS title_no_fit_count,
       COUNT(*) FILTER (WHERE drop_reason = 'personal_email') AS dropped_personal_email,
       COUNT(*) FILTER (WHERE drop_reason = 'domain_mismatch') AS dropped_domain_mismatch,
       COUNT(*) FILTER (WHERE is_qualified = TRUE) AS final_qualified_count,
       COUNT(*) FILTER (WHERE company_fit != 'pending') AS companies_scored,
       COUNT(*) FILTER (WHERE title_fit IN ('fit', 'no_fit')) AS titles_scored,
       COUNT(*) FILTER (WHERE post_fit_checked = TRUE) AS post_fit_checked
     FROM leads
     WHERE campaign_id = $1`,
    [campaignId]
  );

  const a = aggRes.rows[0];
  const campRes = await pool.query(
    `UPDATE campaigns
     SET company_fit_count = $2,
         company_no_fit_count = $3,
         title_fit_count = $4,
         title_no_fit_count = $5,
         dropped_personal_email = $6,
         dropped_domain_mismatch = $7,
         final_qualified_count = $8,
         status = COALESCE($9, status),
         error_message = NULL,
         updated_at = NOW()
     WHERE id = $1
     RETURNING *`,
    [
      campaignId,
      Number(a.company_fit_count || 0),
      Number(a.company_no_fit_count || 0),
      Number(a.title_fit_count || 0),
      Number(a.title_no_fit_count || 0),
      Number(a.dropped_personal_email || 0),
      Number(a.dropped_domain_mismatch || 0),
      Number(a.final_qualified_count || 0),
      status ?? null,
    ]
  );

  return {
    campaign: campRes.rows[0],
    progress: {
      companiesScored: Number(a.companies_scored || 0),
      titlesScored: Number(a.titles_scored || 0),
      postFitChecked: Number(a.post_fit_checked || 0),
    },
  };
}

export async function POST(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  let campaignId = 0;
  try {
    await ensureSchema();
    const { id } = await context.params;
    campaignId = Number(id);
    if (!Number.isInteger(campaignId)) {
      return NextResponse.json({ error: "Invalid campaign ID" }, { status: 400 });
    }

    const campRes = await pool.query(`SELECT * FROM campaigns WHERE id = $1`, [
      campaignId,
    ]);
    if (campRes.rows.length === 0) {
      return NextResponse.json({ error: "Campaign not found" }, { status: 404 });
    }
    const campaign = campRes.rows[0];

    if (campaign.status === "paused") {
      const synced = await syncCampaignCounts(campaignId, "paused");
      return NextResponse.json({ ...synced, done: false, stage: "paused" });
    }

    // Mark as processing
    if (campaign.status !== "processing") {
      await pool.query(
        `UPDATE campaigns SET status = 'processing', updated_at = NOW() WHERE id = $1`,
        [campaignId]
      );
    }

    // STAGE 1: Company Fit (deduplicated by company domain/name, up to 5 unique companies per batch for fast serverless response)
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
       LIMIT 5`,
      [campaignId]
    );

    if (pendingCompaniesRes.rows.length > 0) {
      const candidates = pendingCompaniesRes.rows.map((r) => ({
        key: r.comp_key as string,
        name: r.raw_company_name as string,
        domain: r.company_domain as string,
        industry: r.company_industry as string,
        size: r.company_size as string,
        location: r.company_location as string,
        description: r.company_description as string,
      }));

      const decisions = await evaluateCompanyFitBatch(
        campaign.company_fit_prompt,
        campaign.icp_text,
        candidates
      );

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
           AND COALESCE(NULLIF(LOWER(TRIM(l.company_domain)), ''), NULLIF(LOWER(TRIM(l.raw_company_name)), ''), 'id-' || l.id::text) = v.comp_key`,
        [campaignId, keys, fits, reasons]
      );

      const synced = await syncCampaignCounts(campaignId, "processing");
      return NextResponse.json({
        ...synced,
        done: false,
        stage: "company_fit",
      });
    }

    // STAGE 2: Title Fit (only for company_fit = 'fit', deduplicated by job_title, up to 40 unique titles per batch)
    const pendingTitlesRes = await pool.query(
      `SELECT DISTINCT ON (title_key)
         COALESCE(NULLIF(LOWER(TRIM(job_title)), ''), '__blank__') AS title_key,
         job_title
       FROM leads
       WHERE campaign_id = $1 AND company_fit = 'fit' AND title_fit = 'pending'
       ORDER BY title_key, id
       LIMIT 20`,
      [campaignId]
    );

    if (pendingTitlesRes.rows.length > 0) {
      const candidates = pendingTitlesRes.rows.map((r) => ({
        key: r.title_key as string,
        title: (r.job_title as string) || "(No title provided)",
      }));

      const decisions = await evaluateTitleFitBatch(
        campaign.title_fit_prompt,
        campaign.icp_text,
        candidates
      );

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
           AND COALESCE(NULLIF(LOWER(TRIM(l.job_title)), ''), '__blank__') = v.title_key`,
        [campaignId, keys, fits, reasons]
      );

      const synced = await syncCampaignCounts(campaignId, "processing");
      return NextResponse.json({
        ...synced,
        done: false,
        stage: "title_fit",
      });
    }

    // STAGE 3: Post-Fit Data Checks & Name Cleaning (up to 500 leads per batch)
    const postFitRes = await pool.query(
      `SELECT id, email, company_domain, raw_first_name, raw_last_name, raw_company_name
       FROM leads
       WHERE campaign_id = $1
         AND company_fit = 'fit'
         AND title_fit = 'fit'
         AND post_fit_checked = FALSE
       ORDER BY id
       LIMIT 500`,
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
         WHERE l.id = v.id`,
        [
          ids,
          cleanedFirstNames,
          cleanedLastNames,
          cleanedCompanyNames,
          dropReasons,
          qualifiedFlags,
        ]
      );

      // Check if any more post_fit_checked = FALSE remain
      const remainingRes = await pool.query(
        `SELECT COUNT(*) AS cnt
         FROM leads
         WHERE campaign_id = $1 AND company_fit = 'fit' AND title_fit = 'fit' AND post_fit_checked = FALSE`,
        [campaignId]
      );
      const hasMore = Number(remainingRes.rows[0].cnt) > 0;
      const synced = await syncCampaignCounts(
        campaignId,
        hasMore ? "processing" : "completed"
      );
      return NextResponse.json({
        ...synced,
        done: !hasMore,
        stage: hasMore ? "post_fit" : "completed",
      });
    }

    // Nothing left to process -> mark completed
    const synced = await syncCampaignCounts(campaignId, "completed");
    return NextResponse.json({
      ...synced,
      done: true,
      stage: "completed",
    });
  } catch (err) {
    console.error("POST /api/campaigns/[id]/process-batch error:", err);
    if (campaignId) {
      await pool
        .query(
          `UPDATE campaigns SET status = 'failed', error_message = $2, updated_at = NOW() WHERE id = $1`,
          [campaignId, err instanceof Error ? err.message : "Processing failed"]
        )
        .catch(() => undefined);
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Batch processing failed" },
      { status: 500 }
    );
  }
}
