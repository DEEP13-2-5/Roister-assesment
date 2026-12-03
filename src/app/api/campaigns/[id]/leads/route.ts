import { NextRequest, NextResponse } from "next/server";
import { ensureSchema, pool } from "@/lib/db";

export async function GET(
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

    const { searchParams } = new URL(req.url);
    const page = Math.max(1, Number(searchParams.get("page") || "1"));
    const limit = Math.min(100, Math.max(1, Number(searchParams.get("limit") || "50")));
    const companyFit = searchParams.get("companyFit") || "all";
    const titleFit = searchParams.get("titleFit") || "all";
    const status = searchParams.get("status") || "all"; // all | qualified | dropped
    const search = (searchParams.get("search") || "").trim();

    const conditions: string[] = ["campaign_id = $1"];
    const values: unknown[] = [campaignId];
    let idx = 2;

    if (companyFit !== "all") {
      conditions.push(`company_fit = $${idx++}`);
      values.push(companyFit);
    }
    if (titleFit !== "all") {
      conditions.push(`title_fit = $${idx++}`);
      values.push(titleFit);
    }
    if (status === "qualified") {
      conditions.push(`is_qualified = TRUE`);
    } else if (status === "dropped") {
      conditions.push(`(company_fit = 'no_fit' OR title_fit = 'no_fit' OR drop_reason IS NOT NULL)`);
    }
    if (search) {
      conditions.push(
        `(email ILIKE $${idx} OR raw_first_name ILIKE $${idx} OR raw_company_name ILIKE $${idx} OR job_title ILIKE $${idx})`
      );
      values.push(`%${search}%`);
      idx++;
    }

    const whereClause = conditions.join(" AND ");
    const countRes = await pool.query(
      `SELECT COUNT(*) AS total FROM leads WHERE ${whereClause}`,
      values
    );
    const total = Number(countRes.rows[0].total || 0);

    const offset = (page - 1) * limit;
    const leadsRes = await pool.query(
      `SELECT id, raw_first_name, raw_last_name, cleaned_first_name, cleaned_last_name,
              email, raw_company_name, cleaned_company_name, company_domain,
              company_industry, company_size, company_location, job_title,
              company_fit, company_fit_reason, title_fit, title_fit_reason,
              drop_reason, is_qualified
       FROM leads
       WHERE ${whereClause}
       ORDER BY is_qualified DESC, id ASC
       LIMIT $${idx++} OFFSET $${idx++}`,
      [...values, limit, offset]
    );

    return NextResponse.json({
      leads: leadsRes.rows,
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    });
  } catch (err) {
    console.error("GET /api/campaigns/[id]/leads error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to load leads" },
      { status: 500 }
    );
  }
}
