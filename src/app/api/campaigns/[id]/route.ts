import { NextRequest, NextResponse } from "next/server";
import { ensureSchema, pool } from "@/lib/db";
import { getLlmConfigSummary } from "@/lib/llm";

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    await ensureSchema();
    const { id } = await context.params;
    const campaignId = Number(id);
    if (!Number.isInteger(campaignId)) {
      return NextResponse.json({ error: "Invalid campaign ID" }, { status: 400 });
    }

    const campRes = await pool.query(`SELECT * FROM campaigns WHERE id = $1`, [
      campaignId,
    ]);
    if (campRes.rows.length === 0) {
      return NextResponse.json({ error: "Campaign not found" }, { status: 404 });
    }

    const progressRes = await pool.query(
      `SELECT
         COUNT(*) FILTER (WHERE company_fit != 'pending') AS companies_scored,
         COUNT(*) FILTER (WHERE title_fit IN ('fit', 'no_fit')) AS titles_scored,
         COUNT(*) FILTER (WHERE post_fit_checked = TRUE) AS post_fit_checked
       FROM leads
       WHERE campaign_id = $1`,
      [campaignId]
    );

    return NextResponse.json({
      campaign: campRes.rows[0],
      llmConfig: getLlmConfigSummary(),
      progress: {
        companiesScored: Number(progressRes.rows[0].companies_scored || 0),
        titlesScored: Number(progressRes.rows[0].titles_scored || 0),
        postFitChecked: Number(progressRes.rows[0].post_fit_checked || 0),
      },
    });
  } catch (err) {
    console.error("GET /api/campaigns/[id] error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to load campaign" },
      { status: 500 }
    );
  }
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    await ensureSchema();
    const { id } = await context.params;
    const campaignId = Number(id);
    if (!Number.isInteger(campaignId)) {
      return NextResponse.json({ error: "Invalid campaign ID" }, { status: 400 });
    }

    const body = await req.json();
    const { company_fit_prompt, title_fit_prompt, status, resetForRerun } = body;

    if (resetForRerun) {
      await pool.query(
        `UPDATE leads
         SET company_fit = 'pending',
             company_fit_reason = '',
             title_fit = 'pending',
             title_fit_reason = '',
             post_fit_checked = FALSE,
             drop_reason = NULL,
             is_qualified = FALSE
         WHERE campaign_id = $1`,
        [campaignId]
      );
      await pool.query(
        `UPDATE campaigns
         SET company_fit_prompt = COALESCE($2, company_fit_prompt),
             title_fit_prompt = COALESCE($3, title_fit_prompt),
             status = 'pending',
             company_fit_count = 0,
             company_no_fit_count = 0,
             title_fit_count = 0,
             title_no_fit_count = 0,
             dropped_personal_email = 0,
             dropped_domain_mismatch = 0,
             final_qualified_count = 0,
             error_message = NULL,
             processing_run_id = NULL,
             workflow_run_id = NULL,
             updated_at = NOW()
         WHERE id = $1`,
        [campaignId, company_fit_prompt ?? null, title_fit_prompt ?? null]
      );
    } else {
      await pool.query(
        `UPDATE campaigns
         SET company_fit_prompt = COALESCE($2, company_fit_prompt),
             title_fit_prompt = COALESCE($3, title_fit_prompt),
             status = COALESCE($4, status),
             updated_at = NOW()
         WHERE id = $1`,
        [
          campaignId,
          company_fit_prompt ?? null,
          title_fit_prompt ?? null,
          status ?? null,
        ]
      );
    }

    const updated = await pool.query(`SELECT * FROM campaigns WHERE id = $1`, [
      campaignId,
    ]);
    return NextResponse.json({ campaign: updated.rows[0] });
  } catch (err) {
    console.error("PATCH /api/campaigns/[id] error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to update campaign" },
      { status: 500 }
    );
  }
}

export async function DELETE(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    await ensureSchema();
    const { id } = await context.params;
    const campaignId = Number(id);
    if (!Number.isInteger(campaignId)) {
      return NextResponse.json({ error: "Invalid campaign ID" }, { status: 400 });
    }
    await pool.query(`DELETE FROM campaigns WHERE id = $1`, [campaignId]);
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("DELETE /api/campaigns/[id] error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to delete campaign" },
      { status: 500 }
    );
  }
}
