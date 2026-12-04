import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { HookConflictError } from "workflow/errors";
import { getRun, start } from "workflow/api";
import { ensureSchema, pool } from "@/lib/db";
import { processCampaignWorkflow } from "@/workflows/process-campaign";

export const maxDuration = 60;

const TERMINAL_RUN_STATUSES = new Set(["completed", "failed", "cancelled"]);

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

    const campaignRes = await pool.query(
      `SELECT id, status, processing_run_id, workflow_run_id, updated_at
       FROM campaigns
       WHERE id = $1`,
      [campaignId]
    );
    if (campaignRes.rows.length === 0) {
      return NextResponse.json({ error: "Campaign not found" }, { status: 404 });
    }

    const campaign = campaignRes.rows[0];
    if (campaign.status === "completed") {
      return NextResponse.json({ status: "completed" });
    }

    if (campaign.workflow_run_id) {
      const currentRun = getRun(campaign.workflow_run_id);
      if (await currentRun.exists) {
        const runStatus = await currentRun.status;
        if (!TERMINAL_RUN_STATUSES.has(runStatus)) {
          if (campaign.status === "paused") {
            await pool.query(
              `UPDATE campaigns
               SET status = 'processing', updated_at = NOW()
               WHERE id = $1 AND processing_run_id = $2`,
              [campaignId, campaign.processing_run_id]
            );
          }
          return NextResponse.json(
            { status: "processing", runId: campaign.workflow_run_id },
            { status: 202 }
          );
        }
      }
    } else if (
      campaign.status === "processing" &&
      campaign.processing_run_id &&
      Date.now() - new Date(campaign.updated_at).getTime() < 30_000
    ) {
      return NextResponse.json({ status: "processing" }, { status: 202 });
    }

    if (campaign.processing_run_id) {
      await pool.query(
        `UPDATE campaigns
         SET processing_run_id = NULL, workflow_run_id = NULL
         WHERE id = $1 AND processing_run_id = $2`,
        [campaignId, campaign.processing_run_id]
      );
    }

    const proposedRunId = randomUUID();
    const claimRes = await pool.query(
      `UPDATE campaigns
       SET status = 'processing',
           processing_run_id = COALESCE(processing_run_id, $2),
           workflow_run_id = NULL,
           error_message = NULL,
           updated_at = NOW()
       WHERE id = $1
       RETURNING processing_run_id`,
      [campaignId, proposedRunId]
    );
    const processingRunId = claimRes.rows[0]?.processing_run_id;
    if (typeof processingRunId !== "string") {
      return NextResponse.json(
        { error: "Unable to start campaign processing" },
        { status: 500 }
      );
    }

    const hookToken = `campaign:${campaignId}:${processingRunId}:0`;
    try {
      const run = await start(
        processCampaignWorkflow,
        [campaignId, processingRunId, 0],
        { hook: { token: hookToken } }
      );
      await pool.query(
        `UPDATE campaigns
         SET workflow_run_id = $3, updated_at = NOW()
         WHERE id = $1
           AND processing_run_id = $2
           AND status = 'processing'`,
        [campaignId, processingRunId, run.runId]
      );
      return NextResponse.json(
        { status: "processing", runId: run.runId },
        { status: 202 }
      );
    } catch (error) {
      if (HookConflictError.is(error) && error.conflictingRunId) {
        await pool.query(
          `UPDATE campaigns
           SET workflow_run_id = $3, updated_at = NOW()
           WHERE id = $1 AND processing_run_id = $2`,
          [campaignId, processingRunId, error.conflictingRunId]
        );
        return NextResponse.json(
          { status: "processing", runId: error.conflictingRunId },
          { status: 202 }
        );
      }

      await pool.query(
        `UPDATE campaigns
         SET status = 'failed',
             error_message = $3,
             processing_run_id = NULL,
             workflow_run_id = NULL,
             updated_at = NOW()
         WHERE id = $1 AND processing_run_id = $2`,
        [
          campaignId,
          processingRunId,
          error instanceof Error ? error.message : "Unable to start workflow",
        ]
      );
      throw error;
    }
  } catch (err) {
    console.error("POST /api/campaigns/[id]/process-batch error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Unable to start processing" },
      { status: 500 }
    );
  }
}
