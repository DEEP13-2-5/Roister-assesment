import { NextRequest, NextResponse } from "next/server";
import Papa from "papaparse";
import { ensureSchema, pool } from "@/lib/db";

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

    const campRes = await pool.query(`SELECT name FROM campaigns WHERE id = $1`, [
      campaignId,
    ]);
    if (campRes.rows.length === 0) {
      return NextResponse.json({ error: "Campaign not found" }, { status: 404 });
    }

    const leadsRes = await pool.query(
      `SELECT email, cleaned_first_name, cleaned_last_name, cleaned_company_name,
              company_domain, job_title, company_industry, company_size,
              company_location, company_fit, title_fit
       FROM leads
       WHERE campaign_id = $1 AND is_qualified = TRUE
       ORDER BY id ASC`,
      [campaignId]
    );

    const exportRows = leadsRes.rows.map((r) => ({
      Email: r.email,
      "First Name": r.cleaned_first_name,
      "Last Name": r.cleaned_last_name,
      Company: r.cleaned_company_name,
      "Company Domain": r.company_domain,
      "Job Title": r.job_title,
      Industry: r.company_industry,
      "Company Size": r.company_size,
      Location: r.company_location,
      "Company Fit": r.company_fit,
      "Title Fit": r.title_fit,
    }));

    const csv = Papa.unparse(exportRows);
    const safeName = (campRes.rows[0].name as string)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");

    return new NextResponse(csv, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${safeName || "qualified"}-leads.csv"`,
      },
    });
  } catch (err) {
    console.error("GET /api/campaigns/[id]/export error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to export CSV" },
      { status: 500 }
    );
  }
}
