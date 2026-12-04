# roister — Lead List Qualification

A full-stack Next.js (TypeScript) + PostgreSQL (Neon) web application for B2B outbound lead qualification, ICP prompt generation, and automated data cleaning.

## Architecture Overview

- **Frontend & API:** Next.js App Router (TypeScript + Tailwind CSS) serving both the React UI and Node.js API route handlers.
- **Database:** PostgreSQL hosted on **Neon** (`pg` connection pool with automatic schema initialization on startup via `src/lib/db.ts` and `schema.sql`).
- **LLM Integration:** Configurable chat model client (`src/lib/llm.ts`) defaulting to **OpenRouter** (`openrouter/free`), with optional Gemini or other OpenAI-compatible endpoints via environment variables. OpenRouter rate limits (HTTP 429) are retried up to three times with a two-second delay.
- **Pipeline Stages:**
  1. **Import & Preprocessing (`POST /api/campaigns`):** Extracts text from the uploaded ICP PDF (`pdf-parse`), auto-generates editable Company-Fit and Title-Fit prompts, parses the Leads CSV (`papaparse`, recording unparseable rows without aborting), and filters blank, malformed, and duplicate emails before database insertion.
  2. **Company Fit (`POST /api/campaigns/[id]/process-batch`):** Evaluates companies against the ICP & Company-Fit prompt (`fit` / `no_fit`). Only `fit` companies proceed.
  3. **Title Fit (`POST /api/campaigns/[id]/process-batch`):** Evaluates job titles of company-fit leads against the ICP & Title-Fit prompt (`fit` / `no_fit`).
  4. **Post-Fit Data Checks & Name Cleaning:** Filters public mailbox providers (with exception when company domain matches the provider), verifies email-to-company domain matching (allowing TLD variations), and cleans person names (prefixes/emojis) and company names (suffixes/headlines).
  5. **Reporting & Export (`GET /api/campaigns/[id]/export`):** Displays full processing breakdown metrics, filterable paginated leads table, and one-click CSV export of qualified leads.

## How Large Datasets Are Handled

1. **Chunked Bulk Inserts (`UNNEST`):** Validated CSV rows are inserted into PostgreSQL in batches of 1,000 rows using `UNNEST` array parameters instead of row-by-row queries.
2. **Company & Title Deduplication:** Before calling the LLM, pending leads are grouped by normalized company (`company_domain` / `raw_company_name`) and normalized `job_title`. If 5,000 leads belong to 400 companies, the LLM only evaluates each unique company once and applies the result across all matching leads in SQL.
3. **Durable Background Processing & Pause/Resume:** `POST /api/campaigns/[id]/process-batch` enqueues a Vercel Workflow and returns immediately. Each durable step evaluates one unique company or title, or checks up to five post-fit leads, then persists progress to PostgreSQL. The frontend polls saved campaign status, so work continues across page reloads and does not rely on a long-running browser request. Work is split into 75-step workflow segments to bound replay history; pause, resume, and failed-run recovery continue from saved lead state.
4. **Indexed Pagination:** Database indexes on `(campaign_id, is_qualified)`, `(campaign_id, company_fit)`, and `(campaign_id, title_fit)` keep table filtering and pagination fast.

The Workflow SDK is enabled through `withWorkflow` in `next.config.ts`; Vercel provides the managed workflow runtime when deployed.

## Running Locally

1. **Install dependencies:**
   ```bash
   npm install
   ```

2. **Configure environment variables:**
   Copy `.env.example` to `.env.local` and fill in your credentials:
   ```bash
   cp .env.example .env.local
   ```
   Required variables:
   - `DATABASE_URL` — Your Neon PostgreSQL connection string
   - `LLM_PROVIDER` — `openai` (default) or `gemini`
   - `LLM_MODEL` — `openrouter/free` by default for OpenRouter; the previous `liquid/lfm-3-1.7b:free` setting is migrated automatically
   - `LLM_BASE_URL` — `https://openrouter.ai/api/v1` by default for OpenAI-compatible APIs
   - `LLM_API_KEY` — Your Gemini or OpenAI-compatible API key

3. **Run the development server:**
   ```bash
   npm run dev
   ```
   Open [http://localhost:3000](http://localhost:3000). Tables are created automatically on the first request (or you can run `schema.sql` manually in the Neon SQL Editor).

## Deploying to Vercel

1. Push this repository to a **public** GitHub repository.
2. Import the project in [Vercel](https://vercel.com).
3. Add `DATABASE_URL`, `LLM_PROVIDER`, and `LLM_API_KEY` in **Project Settings → Environment Variables**.
4. Click **Deploy**.
