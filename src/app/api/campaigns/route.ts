import { NextRequest, NextResponse } from "next/server";
import { ensureSchema, pool } from "@/lib/db";
import { isBlankEmail, isValidEmail } from "@/lib/cleaning";
import { parseLeadsCsv, ParsedLeadRow } from "@/lib/csv";
import { generatePromptsFromIcp } from "@/lib/llm";

export async function GET() {
  try {
    await ensureSchema();
    const { rows } = await pool.query(
      `SELECT id, name, status, total_imported, remaining_preprocessed,
              company_fit_count, title_fit_count, final_qualified_count,
              created_at, updated_at
       FROM campaigns
       ORDER BY created_at DESC`
    );
    return NextResponse.json({ campaigns: rows });
  } catch (err) {
    console.error("GET /api/campaigns error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to load campaigns" },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    await ensureSchema();
    const formData = await req.formData();

    const name = (formData.get("name") as string | null)?.trim();
    const csvFile = formData.get("csvFile") as File | null;
    const icpFile = formData.get("icpFile") as File | null;

    if (!name) {
      return NextResponse.json(
        { error: "Campaign name is required." },
        { status: 400 }
      );
    }
    if (!csvFile || !icpFile) {
      return NextResponse.json(
        { error: "Both Leads CSV and ICP PDF files are required." },
        { status: 400 }
      );
    }

    // 1. Extract text from ICP PDF (or plain text fallback)
    const icpBuffer = Buffer.from(await icpFile.arrayBuffer());
    let icpText = "";
    if (icpFile.name.toLowerCase().endsWith(".pdf")) {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const pdfParse = require("pdf-parse/lib/pdf-parse.js");
      const parsedPdf = await pdfParse(icpBuffer);
      icpText = (parsedPdf?.text || "").trim();
    } else {
      icpText = icpBuffer.toString("utf-8").trim();
    }

    if (!icpText) {
      return NextResponse.json(
        { error: "Could not extract readable text from the ICP file." },
        { status: 400 }
      );
    }

    // 2. Generate Company-Fit and Title-Fit prompts from ICP
    const { companyFitPrompt, titleFitPrompt } = await generatePromptsFromIcp(icpText);

    // 3. Parse Leads CSV
    const csvText = await csvFile.text();
    const { rows: parsedRows, parseErrors } = parseLeadsCsv(csvText);

    // 4. Preprocessing checks: blank, malformed, duplicate emails
    let droppedBlank = 0;
    let droppedMalformed = 0;
    let droppedDuplicate = 0;
    const seenEmails = new Set<string>();
    const validRows: ParsedLeadRow[] = [];

    for (const row of parsedRows) {
      if (isBlankEmail(row.email)) {
        droppedBlank++;
        continue;
      }
      const normalizedEmail = row.email.trim().toLowerCase();
      if (!isValidEmail(normalizedEmail)) {
        droppedMalformed++;
        continue;
      }
      if (seenEmails.has(normalizedEmail)) {
        droppedDuplicate++;
        continue;
      }
      seenEmails.add(normalizedEmail);
      validRows.push({ ...row, email: normalizedEmail });
    }

    const totalImported = parsedRows.length;
    const remainingPreprocessed = validRows.length;

    // 5. Insert campaign
    const campaignRes = await pool.query(
      `INSERT INTO campaigns (
         name, status, icp_text, company_fit_prompt, title_fit_prompt,
         total_imported, parse_errors, dropped_blank, dropped_malformed,
         dropped_duplicate, remaining_preprocessed
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       RETURNING *`,
      [
        name,
        remainingPreprocessed === 0 ? "completed" : "pending",
        icpText,
        companyFitPrompt,
        titleFitPrompt,
        totalImported,
        parseErrors,
        droppedBlank,
        droppedMalformed,
        droppedDuplicate,
        remainingPreprocessed,
      ]
    );

    const campaign = campaignRes.rows[0];

    // 6. Bulk insert valid leads in chunks of 1,000 using UNNEST
    const CHUNK_SIZE = 1000;
    for (let i = 0; i < validRows.length; i += CHUNK_SIZE) {
      const chunk = validRows.slice(i, i + CHUNK_SIZE);
      await pool.query(
        `INSERT INTO leads (
           campaign_id, raw_first_name, raw_last_name, email,
           raw_company_name, company_domain, company_industry,
           company_size, company_location, company_description,
           job_title, raw_data
         )
         SELECT * FROM UNNEST(
           $1::int[], $2::text[], $3::text[], $4::text[],
           $5::text[], $6::text[], $7::text[],
           $8::text[], $9::text[], $10::text[],
           $11::text[], $12::jsonb[]
         )`,
        [
          chunk.map(() => campaign.id),
          chunk.map((r) => r.raw_first_name),
          chunk.map((r) => r.raw_last_name),
          chunk.map((r) => r.email),
          chunk.map((r) => r.raw_company_name),
          chunk.map((r) => r.company_domain),
          chunk.map((r) => r.company_industry),
          chunk.map((r) => r.company_size),
          chunk.map((r) => r.company_location),
          chunk.map((r) => r.company_description),
          chunk.map((r) => r.job_title),
          chunk.map((r) => JSON.stringify(r.raw_data)),
        ]
      );
    }

    return NextResponse.json({ campaign }, { status: 201 });
  } catch (err) {
    console.error("POST /api/campaigns error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to create campaign" },
      { status: 500 }
    );
  }
}
