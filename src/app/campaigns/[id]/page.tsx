"use client";

import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useParams, useSearchParams } from "next/navigation";
import Link from "next/link";
import {
  ArrowLeft,
  CheckCircle2,
  Download,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  Save,
  Search,
} from "lucide-react";

interface Campaign {
  id: number;
  name: string;
  status: string;
  icp_text: string;
  company_fit_prompt: string;
  title_fit_prompt: string;
  total_imported: number;
  parse_errors: number;
  dropped_blank: number;
  dropped_malformed: number;
  dropped_duplicate: number;
  remaining_preprocessed: number;
  company_fit_count: number;
  company_no_fit_count: number;
  title_fit_count: number;
  title_no_fit_count: number;
  dropped_personal_email: number;
  dropped_domain_mismatch: number;
  final_qualified_count: number;
  error_message: string | null;
  created_at: string;
}

interface Progress {
  companiesScored: number;
  titlesScored: number;
  postFitChecked: number;
}

interface LlmConfigSummary {
  provider: string;
  model: string;
}

interface Lead {
  id: number;
  raw_first_name: string;
  raw_last_name: string;
  cleaned_first_name: string;
  cleaned_last_name: string;
  email: string;
  raw_company_name: string;
  cleaned_company_name: string;
  company_domain: string;
  job_title: string;
  company_fit: string;
  company_fit_reason: string;
  title_fit: string;
  title_fit_reason: string;
  drop_reason: string | null;
  is_qualified: boolean;
}

type TabKey = "overview" | "prompts" | "leads";

function FitBadge({ value }: { value: string }) {
  if (value === "fit") {
    return (
      <span className="inline-flex px-2 py-0.5 rounded-full text-xs font-medium bg-emerald-50 text-emerald-700 border border-emerald-200">
        Fit
      </span>
    );
  }
  if (value === "no_fit") {
    return (
      <span className="inline-flex px-2 py-0.5 rounded-full text-xs font-medium bg-rose-50 text-rose-700 border border-rose-200">
        No Fit
      </span>
    );
  }
  if (value === "skipped") {
    return (
      <span className="inline-flex px-2 py-0.5 rounded-full text-xs font-medium bg-slate-100 text-slate-500">
        Skipped
      </span>
    );
  }
  return (
    <span className="inline-flex px-2 py-0.5 rounded-full text-xs font-medium bg-amber-50 text-amber-700">
      Pending
    </span>
  );
}

function CampaignDetailContent() {
  const params = useParams<{ id: string }>();
  const searchParams = useSearchParams();
  const campaignId = params.id;

  const [tab, setTab] = useState<TabKey>("overview");
  const [campaign, setCampaign] = useState<Campaign | null>(null);
  const [llmConfig, setLlmConfig] = useState<LlmConfigSummary>({
    provider: "openai",
    model: "openrouter/free",
  });
  const [progress, setProgress] = useState<Progress>({
    companiesScored: 0,
    titlesScored: 0,
    postFitChecked: 0,
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Batch runner state
  const [isRunning, setIsRunning] = useState(false);
  const stopRequestedRef = useRef(false);
  const autoStartedRef = useRef(false);

  // Editable prompts state
  const [companyPrompt, setCompanyPrompt] = useState("");
  const [titlePrompt, setTitlePrompt] = useState("");
  const [savingPrompts, setSavingPrompts] = useState(false);
  const [promptMessage, setPromptMessage] = useState<string | null>(null);

  // Leads table state
  const [leads, setLeads] = useState<Lead[]>([]);
  const [leadsTotal, setLeadsTotal] = useState(0);
  const [leadsPage, setLeadsPage] = useState(1);
  const [leadsTotalPages, setLeadsTotalPages] = useState(1);
  const [companyFilter, setCompanyFilter] = useState("all");
  const [titleFilter, setTitleFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [leadsLoading, setLeadsLoading] = useState(false);

  const fetchCampaign = useCallback(async () => {
    try {
      const res = await fetch(`/api/campaigns/${campaignId}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to load campaign");
      setCampaign(data.campaign);
      setLlmConfig(data.llmConfig);
      setProgress(data.progress);
      setCompanyPrompt(data.campaign.company_fit_prompt || "");
      setTitlePrompt(data.campaign.title_fit_prompt || "");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load campaign");
    } finally {
      setLoading(false);
    }
  }, [campaignId]);

  const fetchLeads = useCallback(async () => {
    try {
      setLeadsLoading(true);
      const qs = new URLSearchParams({
        page: String(leadsPage),
        limit: "50",
        companyFit: companyFilter,
        titleFit: titleFilter,
        status: statusFilter,
        search: searchQuery,
      });
      const res = await fetch(`/api/campaigns/${campaignId}/leads?${qs}`);
      const data = await res.json();
      if (res.ok) {
        setLeads(data.leads || []);
        setLeadsTotal(data.total || 0);
        setLeadsTotalPages(data.totalPages || 1);
      }
    } finally {
      setLeadsLoading(false);
    }
  }, [campaignId, leadsPage, companyFilter, titleFilter, statusFilter, searchQuery]);

  const runBatchLoop = useCallback(async () => {
    if (isRunning) return;
    stopRequestedRef.current = false;
    autoStartedRef.current = true;
    setIsRunning(true);
    setError(null);

    try {
      const startRes = await fetch(
        `/api/campaigns/${campaignId}/process-batch`,
        { method: "POST" }
      );
      const startData = await startRes.json();
      if (!startRes.ok) {
        throw new Error(startData.error || "Failed to start campaign processing");
      }
      await fetchCampaign();

      let status = startData.status as string;
      while (
        !stopRequestedRef.current &&
        status !== "completed" &&
        status !== "paused" &&
        status !== "failed"
      ) {
        await new Promise((resolve) => setTimeout(resolve, 2000));
        if (stopRequestedRef.current) break;

        const statusRes = await fetch(`/api/campaigns/${campaignId}`);
        const statusData = await statusRes.json();
        if (!statusRes.ok) {
          throw new Error(statusData.error || "Failed to check campaign progress");
        }
        setCampaign(statusData.campaign);
        setLlmConfig(statusData.llmConfig);
        setProgress(statusData.progress);
        status = statusData.campaign.status;
      }

      if (status === "failed") {
        const latest = await fetch(`/api/campaigns/${campaignId}`);
        const latestData = await latest.json();
        throw new Error(
          latestData.campaign?.error_message || "Campaign processing failed"
        );
      }
    } catch (err) {
      setError(
        err instanceof TypeError && err.message === "Failed to fetch"
          ? "Unable to reach the campaign service. Background processing may still be running; reload to check its status."
          : err instanceof Error
            ? err.message
            : "Processing error"
      );
      await fetchCampaign();
    } finally {
      setIsRunning(false);
      fetchLeads();
    }
  }, [campaignId, isRunning, fetchCampaign, fetchLeads]);

  useEffect(() => {
    autoStartedRef.current = false;
    let active = true;
    fetch(`/api/campaigns/${campaignId}`)
      .then((res) => res.json().then((data) => ({ ok: res.ok, data })))
      .then(({ ok, data }) => {
        if (!active) return;
        if (!ok) throw new Error(data.error || "Failed to load campaign");
        setCampaign(data.campaign);
        setLlmConfig(data.llmConfig);
        setProgress(data.progress);
        setCompanyPrompt(data.campaign.company_fit_prompt || "");
        setTitlePrompt(data.campaign.title_fit_prompt || "");
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : "Failed to load campaign");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [campaignId]);

  useEffect(() => {
    if (
      campaign &&
      (campaign.status === "processing" ||
        (searchParams.get("autostart") === "1" &&
          campaign.status === "pending")) &&
      !isRunning &&
      !autoStartedRef.current
    ) {
      autoStartedRef.current = true;
      runBatchLoop();
    }
  }, [searchParams, campaign, isRunning, runBatchLoop]);

  useEffect(() => {
    if (tab === "leads") {
      fetchLeads();
    }
  }, [tab, fetchLeads]);

  async function handlePause() {
    try {
      const res = await fetch(`/api/campaigns/${campaignId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "paused" }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to pause processing");
      stopRequestedRef.current = true;
      setCampaign(data.campaign);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to pause processing");
    }
  }

  async function handleSavePrompts(rerun: boolean) {
    try {
      setSavingPrompts(true);
      setPromptMessage(null);
      const res = await fetch(`/api/campaigns/${campaignId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          company_fit_prompt: companyPrompt,
          title_fit_prompt: titlePrompt,
          resetForRerun: rerun,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to save prompts");
      setCampaign(data.campaign);
      setPromptMessage(
        rerun ? "Prompts saved. Restarting pipeline..." : "Prompts saved."
      );
      if (rerun) {
        setTab("overview");
        setTimeout(() => runBatchLoop(), 150);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save prompts");
    } finally {
      setSavingPrompts(false);
    }
  }

  if (loading) {
    return (
      <div className="max-w-5xl mx-auto py-16 text-center text-slate-400">
        Loading campaign...
      </div>
    );
  }

  if (!campaign) {
    return (
      <div className="max-w-5xl mx-auto py-16 text-center text-rose-600">
        {error || "Campaign not found"}
      </div>
    );
  }

  const totalValid = Math.max(1, campaign.remaining_preprocessed);
  const companyPct = Math.round((progress.companiesScored / totalValid) * 100);
  const titleTarget = Math.max(1, campaign.company_fit_count);
  const titlePct =
    campaign.company_fit_count > 0
      ? Math.round((progress.titlesScored / titleTarget) * 100)
      : campaign.status === "completed"
      ? 100
      : 0;
  const overallPct =
    campaign.status === "completed"
      ? 100
      : Math.min(99, Math.round(companyPct * 0.55 + titlePct * 0.45));

  return (
    <div className="max-w-6xl mx-auto space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <Link
            href="/"
            className="p-2 rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
          >
            <ArrowLeft className="w-4 h-4" />
          </Link>
          <div>
            <div className="flex items-center gap-2.5">
              <h1 className="text-xl font-semibold text-slate-900">
                {campaign.name}
              </h1>
              <span className="px-2.5 py-0.5 rounded-full text-xs font-medium border capitalize bg-white border-slate-200 text-slate-700">
                {isRunning ? "processing" : campaign.status}
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              Created {new Date(campaign.created_at).toLocaleString()}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {isRunning ? (
            <button
              onClick={handlePause}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-amber-300 bg-amber-50 text-amber-800 text-sm font-medium hover:bg-amber-100"
            >
              <Pause className="w-4 h-4" />
              Pause
            </button>
          ) : (
            campaign.status !== "completed" && (
              <button
                onClick={runBatchLoop}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-blue-600 text-white text-sm font-medium hover:bg-blue-700"
              >
                <Play className="w-4 h-4" />
                {campaign.status === "paused" || campaign.status === "failed"
                  ? "Resume Processing"
                  : campaign.status === "processing"
                    ? "View Progress"
                    : "Start Processing"}
              </button>
            )
          )}

          <a
            href={`/api/campaigns/${campaign.id}/export`}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-200 bg-white text-slate-700 text-sm font-medium hover:bg-slate-50"
          >
            <Download className="w-4 h-4" />
            Export CSV
          </a>
        </div>
      </div>

      {error && (
        <div className="p-3.5 rounded-lg bg-rose-50 border border-rose-200 text-sm text-rose-700">
          {error}
        </div>
      )}

      {/* Processing Progress Card */}
      {(isRunning || campaign.status !== "completed") && (
        <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-4">
          <div className="flex items-center justify-between text-sm">
            <div className="flex items-center gap-2 font-medium text-slate-800">
              {isRunning ? (
                <Loader2 className="w-4 h-4 text-blue-600 animate-spin" />
              ) : (
                <CheckCircle2 className="w-4 h-4 text-slate-400" />
              )}
              <span>
                {isRunning
                  ? "Processing leads in batches..."
                  : campaign.status === "paused"
                  ? "Processing paused — click Resume Processing to continue"
                  : campaign.status === "failed"
                  ? `Processing interrupted: ${campaign.error_message || "Unknown error"}`
                  : "Ready to process leads"}
              </span>
            </div>
            <span className="font-semibold tabular-nums text-slate-700">
              {overallPct}%
            </span>
          </div>

          <div className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden">
            <div
              className="h-full bg-blue-600 transition-all duration-300"
              style={{ width: `${overallPct}%` }}
            />
          </div>

          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 pt-1 text-center">
            <div className="p-3 rounded-lg bg-slate-50 border border-slate-100">
              <div className="text-xs text-slate-500">Leads Imported</div>
              <div className="text-lg font-semibold tabular-nums mt-0.5">
                {campaign.total_imported.toLocaleString()}
              </div>
            </div>
            <div className="p-3 rounded-lg bg-slate-50 border border-slate-100">
              <div className="text-xs text-slate-500">After Cleaning</div>
              <div className="text-lg font-semibold tabular-nums mt-0.5">
                {campaign.remaining_preprocessed.toLocaleString()}
              </div>
            </div>
            <div className="p-3 rounded-lg bg-slate-50 border border-slate-100">
              <div className="text-xs text-slate-500">Companies Scored</div>
              <div className="text-lg font-semibold tabular-nums mt-0.5">
                {progress.companiesScored.toLocaleString()}
              </div>
            </div>
            <div className="p-3 rounded-lg bg-slate-50 border border-slate-100">
              <div className="text-xs text-slate-500">Titles Scored</div>
              <div className="text-lg font-semibold tabular-nums mt-0.5">
                {progress.titlesScored.toLocaleString()}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Tabs */}
      <div className="border-b border-slate-200 flex gap-6">
        {(
          [
            { key: "overview", label: "Overview" },
            { key: "prompts", label: "Prompts & ICP" },
            { key: "leads", label: `Leads (${campaign.remaining_preprocessed.toLocaleString()})` },
          ] as const
        ).map((t) => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            className={`pb-3 text-sm font-medium border-b-2 transition-colors ${
              tab === t.key
                ? "border-blue-600 text-blue-600"
                : "border-transparent text-slate-500 hover:text-slate-800"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* TAB 1: OVERVIEW / SUMMARY */}
      {tab === "overview" && (
        <div className="space-y-6">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm">
              <div className="text-xs font-medium text-slate-500">Total Imported</div>
              <div className="text-2xl font-semibold tabular-nums mt-1">
                {campaign.total_imported.toLocaleString()}
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm">
              <div className="text-xs font-medium text-slate-500">After Preprocessing</div>
              <div className="text-2xl font-semibold tabular-nums mt-1">
                {campaign.remaining_preprocessed.toLocaleString()}
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm">
              <div className="text-xs font-medium text-slate-500">Company Fit</div>
              <div className="text-2xl font-semibold tabular-nums mt-1 text-blue-600">
                {campaign.company_fit_count.toLocaleString()}
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm">
              <div className="text-xs font-medium text-slate-500">Final Qualified Leads</div>
              <div className="text-2xl font-semibold tabular-nums mt-1 text-emerald-600">
                {campaign.final_qualified_count.toLocaleString()}
              </div>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-6 shadow-sm">
            <h2 className="text-base font-semibold text-slate-900 mb-4">
              Processing Breakdown
            </h2>
            <div className="divide-y divide-slate-100 text-sm">
              {[
                ["Total imported leads", campaign.total_imported],
                ["Leads dropped due to blank emails", campaign.dropped_blank],
                ["Leads dropped due to malformed emails", campaign.dropped_malformed],
                ["Leads dropped due to duplicate emails", campaign.dropped_duplicate],
                ["Leads remaining after preprocessing", campaign.remaining_preprocessed],
                ["Company fit", campaign.company_fit_count],
                ["Company no-fit", campaign.company_no_fit_count],
                ["Title fit", campaign.title_fit_count],
                ["Title no-fit", campaign.title_no_fit_count],
                ["Leads dropped due to personal email addresses", campaign.dropped_personal_email],
                ["Leads dropped due to domain mismatches", campaign.dropped_domain_mismatch],
                ["Final qualified leads", campaign.final_qualified_count],
              ].map(([label, val]) => (
                <div key={String(label)} className="py-2.5 flex items-center justify-between">
                  <span className="text-slate-600">{label}</span>
                  <span className="font-medium tabular-nums text-slate-900">
                    {Number(val).toLocaleString()}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: PROMPTS & ICP */}
      {tab === "prompts" && (
        <div className="space-y-6">
          {promptMessage && (
            <div className="p-3.5 rounded-lg bg-emerald-50 border border-emerald-200 text-sm text-emerald-700">
              {promptMessage}
            </div>
          )}

          <div className="grid md:grid-cols-2 gap-6">
            <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-2">
              <label className="block text-sm font-semibold text-slate-800">
                Company-Fit Prompt
              </label>
              <textarea
                rows={8}
                value={companyPrompt}
                onChange={(e) => setCompanyPrompt(e.target.value)}
                className="w-full p-3 rounded-lg border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-2">
              <label className="block text-sm font-semibold text-slate-800">
                Title-Fit Prompt
              </label>
              <textarea
                rows={8}
                value={titlePrompt}
                onChange={(e) => setTitlePrompt(e.target.value)}
                className="w-full p-3 rounded-lg border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm">
            <div className="text-sm font-semibold text-slate-800">Active model</div>
            <div className="mt-1 flex flex-wrap items-center gap-x-2 text-sm text-slate-600">
              <code className="rounded bg-slate-100 px-2 py-1 text-slate-900">
                {llmConfig.model}
              </code>
              <span>via {llmConfig.provider}</span>
              <span className="text-xs text-slate-400">
                Configured by deployment environment variables
              </span>
            </div>
          </div>

          <div className="flex items-center justify-end gap-3">
            <button
              onClick={() => handleSavePrompts(false)}
              disabled={savingPrompts}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg border border-slate-200 bg-white text-slate-700 text-sm font-medium hover:bg-slate-50"
            >
              <Save className="w-4 h-4" />
              Save Prompts
            </button>
            <button
              onClick={() => handleSavePrompts(true)}
              disabled={savingPrompts || isRunning}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-blue-600 text-white text-sm font-medium hover:bg-blue-700 disabled:opacity-60"
            >
              <RefreshCw className="w-4 h-4" />
              Save & Re-run Pipeline
            </button>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-2">
            <h3 className="text-sm font-semibold text-slate-800">
              Extracted ICP Document Text
            </h3>
            <pre className="whitespace-pre-wrap text-xs text-slate-600 bg-slate-50 p-4 rounded-lg border border-slate-100 max-h-72 overflow-y-auto font-sans">
              {campaign.icp_text}
            </pre>
          </div>
        </div>
      )}

      {/* TAB 3: LEADS RESULTS TABLE */}
      {tab === "leads" && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
                <input
                  type="text"
                  placeholder="Search email, name, company..."
                  value={searchQuery}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    setLeadsPage(1);
                  }}
                  className="pl-9 pr-3 py-1.5 rounded-lg border border-slate-300 bg-white text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>

              <select
                value={companyFilter}
                onChange={(e) => {
                  setCompanyFilter(e.target.value);
                  setLeadsPage(1);
                }}
                className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-sm"
              >
                <option value="all">Company Fit: All</option>
                <option value="fit">Company Fit: Fit</option>
                <option value="no_fit">Company Fit: No Fit</option>
              </select>

              <select
                value={titleFilter}
                onChange={(e) => {
                  setTitleFilter(e.target.value);
                  setLeadsPage(1);
                }}
                className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-sm"
              >
                <option value="all">Title Fit: All</option>
                <option value="fit">Title Fit: Fit</option>
                <option value="no_fit">Title Fit: No Fit</option>
              </select>

              <select
                value={statusFilter}
                onChange={(e) => {
                  setStatusFilter(e.target.value);
                  setLeadsPage(1);
                }}
                className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-sm"
              >
                <option value="all">Status: All</option>
                <option value="qualified">Status: Qualified</option>
                <option value="dropped">Status: Dropped</option>
              </select>
            </div>

            <a
              href={`/api/campaigns/${campaign.id}/export`}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-blue-600 text-white text-sm font-medium hover:bg-blue-700"
            >
              <Download className="w-4 h-4" />
              Export CSV
            </a>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl shadow-sm overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500 uppercase tracking-wider">
                    <th className="py-3 px-4">Email</th>
                    <th className="py-3 px-4">Name</th>
                    <th className="py-3 px-4">Company</th>
                    <th className="py-3 px-4">Job Title</th>
                    <th className="py-3 px-4">Company Fit</th>
                    <th className="py-3 px-4">Title Fit</th>
                    <th className="py-3 px-4">Final Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {leadsLoading ? (
                    <tr>
                      <td colSpan={7} className="py-10 text-center text-slate-400">
                        Loading leads...
                      </td>
                    </tr>
                  ) : leads.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-10 text-center text-slate-400">
                        No matching leads found.
                      </td>
                    </tr>
                  ) : (
                    leads.map((lead) => {
                      const displayFirst =
                        lead.cleaned_first_name || lead.raw_first_name;
                      const displayLast =
                        lead.cleaned_last_name || lead.raw_last_name;
                      const displayCompany =
                        lead.cleaned_company_name || lead.raw_company_name;
                      return (
                        <tr key={lead.id} className="hover:bg-slate-50/70">
                          <td className="py-3 px-4 font-mono text-xs text-slate-700">
                            {lead.email}
                          </td>
                          <td className="py-3 px-4 text-slate-900">
                            {[displayFirst, displayLast].filter(Boolean).join(" ") || "—"}
                          </td>
                          <td className="py-3 px-4 text-slate-700">
                            {displayCompany || "—"}
                          </td>
                          <td className="py-3 px-4 text-slate-600 max-w-xs truncate">
                            {lead.job_title || "—"}
                          </td>
                          <td className="py-3 px-4">
                            <FitBadge value={lead.company_fit} />
                          </td>
                          <td className="py-3 px-4">
                            <FitBadge value={lead.title_fit} />
                          </td>
                          <td className="py-3 px-4">
                            {lead.is_qualified ? (
                              <span className="inline-flex px-2 py-0.5 rounded-full text-xs font-medium bg-emerald-50 text-emerald-700 border border-emerald-200">
                                Qualified
                              </span>
                            ) : lead.drop_reason ? (
                              <span className="inline-flex px-2 py-0.5 rounded-full text-xs font-medium bg-amber-50 text-amber-700 border border-amber-200">
                                {lead.drop_reason.replace("_", " ")}
                              </span>
                            ) : (
                              <span className="text-xs text-slate-400">—</span>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            <div className="px-4 py-3 border-t border-slate-200 bg-slate-50/50 flex items-center justify-between text-xs text-slate-600">
              <span>
                Showing page {leadsPage} of {leadsTotalPages} ({leadsTotal.toLocaleString()} leads)
              </span>
              <div className="flex items-center gap-2">
                <button
                  disabled={leadsPage <= 1}
                  onClick={() => setLeadsPage((p) => Math.max(1, p - 1))}
                  className="px-3 py-1 rounded border border-slate-300 bg-white disabled:opacity-50"
                >
                  Previous
                </button>
                <button
                  disabled={leadsPage >= leadsTotalPages}
                  onClick={() =>
                    setLeadsPage((p) => Math.min(leadsTotalPages, p + 1))
                  }
                  className="px-3 py-1 rounded border border-slate-300 bg-white disabled:opacity-50"
                >
                  Next
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default function CampaignDetailPage() {
  return (
    <Suspense
      fallback={
        <div className="max-w-5xl mx-auto py-16 text-center text-slate-400">
          Loading campaign...
        </div>
      }
    >
      <CampaignDetailContent />
    </Suspense>
  );
}
