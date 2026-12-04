import { Pool } from "pg";

declare global {
  var __pgPool: Pool | undefined;
  var __schemaReady: Promise<void> | undefined;
}

function getPool(): Pool {
  if (!process.env.DATABASE_URL) {
    throw new Error(
      "DATABASE_URL is not set. Please add your Neon PostgreSQL connection string to .env.local or Vercel environment variables."
    );
  }

  if (!globalThis.__pgPool) {
    const rawUrl = process.env.DATABASE_URL;
    const isLocal = rawUrl.includes("localhost") || rawUrl.includes("127.0.0.1");
    let cleanUrl = rawUrl;
    try {
      const parsed = new URL(rawUrl);
      parsed.searchParams.delete("sslmode");
      cleanUrl = parsed.toString();
    } catch {
      // Keep rawUrl if URL parsing fails
    }

    globalThis.__pgPool = new Pool({
      connectionString: cleanUrl,
      ssl: isLocal ? false : { rejectUnauthorized: false },
      max: 10,
    });
  }
  return globalThis.__pgPool;
}

export const pool = new Proxy({} as Pool, {
  get(_target, prop) {
    const p = getPool();
    const value = Reflect.get(p, prop);
    return typeof value === "function" ? value.bind(p) : value;
  },
});

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS campaigns (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  icp_text TEXT NOT NULL DEFAULT '',
  company_fit_prompt TEXT NOT NULL DEFAULT '',
  title_fit_prompt TEXT NOT NULL DEFAULT '',
  total_imported INT NOT NULL DEFAULT 0,
  parse_errors INT NOT NULL DEFAULT 0,
  dropped_blank INT NOT NULL DEFAULT 0,
  dropped_malformed INT NOT NULL DEFAULT 0,
  dropped_duplicate INT NOT NULL DEFAULT 0,
  remaining_preprocessed INT NOT NULL DEFAULT 0,
  company_fit_count INT NOT NULL DEFAULT 0,
  company_no_fit_count INT NOT NULL DEFAULT 0,
  title_fit_count INT NOT NULL DEFAULT 0,
  title_no_fit_count INT NOT NULL DEFAULT 0,
  dropped_personal_email INT NOT NULL DEFAULT 0,
  dropped_domain_mismatch INT NOT NULL DEFAULT 0,
  final_qualified_count INT NOT NULL DEFAULT 0,
  error_message TEXT,
  processing_run_id TEXT,
  workflow_run_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS processing_run_id TEXT;
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS workflow_run_id TEXT;

CREATE TABLE IF NOT EXISTS leads (
  id SERIAL PRIMARY KEY,
  campaign_id INT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  raw_first_name TEXT NOT NULL DEFAULT '',
  raw_last_name TEXT NOT NULL DEFAULT '',
  cleaned_first_name TEXT NOT NULL DEFAULT '',
  cleaned_last_name TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  raw_company_name TEXT NOT NULL DEFAULT '',
  cleaned_company_name TEXT NOT NULL DEFAULT '',
  company_domain TEXT NOT NULL DEFAULT '',
  company_industry TEXT NOT NULL DEFAULT '',
  company_size TEXT NOT NULL DEFAULT '',
  company_location TEXT NOT NULL DEFAULT '',
  company_description TEXT NOT NULL DEFAULT '',
  job_title TEXT NOT NULL DEFAULT '',
  company_fit TEXT NOT NULL DEFAULT 'pending',
  company_fit_reason TEXT NOT NULL DEFAULT '',
  title_fit TEXT NOT NULL DEFAULT 'pending',
  title_fit_reason TEXT NOT NULL DEFAULT '',
  post_fit_checked BOOLEAN NOT NULL DEFAULT FALSE,
  drop_reason TEXT,
  is_qualified BOOLEAN NOT NULL DEFAULT FALSE,
  raw_data JSONB
);

CREATE INDEX IF NOT EXISTS idx_leads_campaign_id ON leads(campaign_id);
CREATE INDEX IF NOT EXISTS idx_leads_campaign_company_fit ON leads(campaign_id, company_fit);
CREATE INDEX IF NOT EXISTS idx_leads_campaign_title_fit ON leads(campaign_id, title_fit);
CREATE INDEX IF NOT EXISTS idx_leads_campaign_qualified ON leads(campaign_id, is_qualified);
`;

export async function ensureSchema(): Promise<void> {
  if (!globalThis.__schemaReady) {
    globalThis.__schemaReady = getPool()
      .query(SCHEMA_SQL)
      .then(() => undefined)
      .catch((err) => {
        globalThis.__schemaReady = undefined;
        throw err;
      });
  }
  return globalThis.__schemaReady;
}
