import Papa from "papaparse";

export interface ParsedLeadRow {
  raw_first_name: string;
  raw_last_name: string;
  email: string;
  raw_company_name: string;
  company_domain: string;
  company_industry: string;
  company_size: string;
  company_location: string;
  company_description: string;
  job_title: string;
  raw_data: Record<string, string>;
}

function pickField(row: Record<string, string>, candidates: string[]): string {
  const entries = Object.entries(row);
  // 1. Exact lowercase match
  for (const cand of candidates) {
    for (const [k, v] of entries) {
      if (k.trim().toLowerCase() === cand) {
        return (v ?? "").trim();
      }
    }
  }
  // 2. Normalized alphanumeric match
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  for (const cand of candidates) {
    const normCand = norm(cand);
    for (const [k, v] of entries) {
      if (norm(k) === normCand) {
        return (v ?? "").trim();
      }
    }
  }
  return "";
}

export function parseLeadsCsv(csvText: string): {
  rows: ParsedLeadRow[];
  parseErrors: number;
} {
  const result = Papa.parse<Record<string, string>>(csvText, {
    header: true,
    skipEmptyLines: true,
    transformHeader: (h) => h.trim(),
  });

  const errorRows = new Set<number>();
  for (const err of result.errors) {
    if (typeof err.row === "number") {
      errorRows.add(err.row);
    }
  }

  const rows: ParsedLeadRow[] = [];
  let parseErrors = errorRows.size;

  result.data.forEach((row, idx) => {
    if (!row || typeof row !== "object") {
      parseErrors++;
      return;
    }
    if (errorRows.has(idx) && Object.keys(row).length === 0) {
      return;
    }

    const email = pickField(row, [
      "email",
      "email_address",
      "email address",
      "work_email",
      "work email",
      "contact_email",
      "lead_email",
    ]);

    const firstName = pickField(row, [
      "first_name",
      "first name",
      "firstname",
      "fname",
      "given_name",
      "name",
    ]);

    const lastName = pickField(row, [
      "last_name",
      "last name",
      "lastname",
      "lname",
      "surname",
      "family_name",
    ]);

    const companyName = pickField(row, [
      "company",
      "company_name",
      "company name",
      "organization",
      "organization_name",
      "account_name",
    ]);

    const companyDomain = pickField(row, [
      "company_domain",
      "company domain",
      "domain",
      "website",
      "company_website",
      "company website",
      "url",
    ]);

    const industry = pickField(row, [
      "industry",
      "company_industry",
      "company industry",
      "sector",
    ]);

    const companySize = pickField(row, [
      "employees",
      "employee_count",
      "company_size",
      "company size",
      "headcount",
      "num_employees",
      "# employees",
    ]);

    const location = pickField(row, [
      "location",
      "company_location",
      "country",
      "city",
      "headquarters",
      "hq",
      "region",
    ]);

    const description = pickField(row, [
      "company_description",
      "company description",
      "description",
      "about",
      "company_about",
      "summary",
      "segment",
    ]);

    const jobTitle = pickField(row, [
      "job_title",
      "job title",
      "title",
      "role",
      "position",
      "headline",
    ]);

    rows.push({
      raw_first_name: firstName,
      raw_last_name: lastName,
      email,
      raw_company_name: companyName,
      company_domain: companyDomain,
      company_industry: industry,
      company_size: companySize,
      company_location: location,
      company_description: description,
      job_title: jobTitle,
      raw_data: row,
    });
  });

  return { rows, parseErrors };
}
