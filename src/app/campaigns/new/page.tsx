"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { ArrowLeft, Upload, FileSpreadsheet, FileText, Loader2 } from "lucide-react";

export default function NewCampaignPage() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [csvFile, setCsvFile] = useState<File | null>(null);
  const [icpFile, setIcpFile] = useState<File | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim() || !csvFile || !icpFile) {
      setError("Please enter a campaign name and upload both CSV and ICP files.");
      return;
    }

    try {
      setSubmitting(true);
      setError(null);
      const formData = new FormData();
      formData.append("name", name.trim());
      formData.append("csvFile", csvFile);
      formData.append("icpFile", icpFile);

      const res = await fetch("/api/campaigns", {
        method: "POST",
        body: formData,
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to create campaign");
      }

      router.push(`/campaigns/${data.campaign.id}?autostart=1`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create campaign");
      setSubmitting(false);
    }
  }

  return (
    <div className="max-w-2xl mx-auto space-y-6">
      <div>
        <Link
          href="/"
          className="inline-flex items-center gap-1.5 text-sm text-slate-500 hover:text-slate-900 mb-3"
        >
          <ArrowLeft className="w-4 h-4" />
          Back to Campaigns
        </Link>
        <h1 className="text-2xl font-semibold text-slate-900">Create Campaign</h1>
        <p className="text-sm text-slate-500 mt-1">
          Upload your raw leads CSV and Ideal Customer Profile (ICP) PDF to generate prompts and start qualification.
        </p>
      </div>

      <form
        onSubmit={handleSubmit}
        className="bg-white border border-slate-200 rounded-xl shadow-sm p-6 space-y-6"
      >
        {error && (
          <div className="p-3.5 rounded-lg bg-rose-50 border border-rose-200 text-sm text-rose-700">
            {error}
          </div>
        )}

        <div>
          <label
            htmlFor="campaign-name"
            className="block text-sm font-medium text-slate-700 mb-1.5"
          >
            Campaign Name
          </label>
          <input
            id="campaign-name"
            type="text"
            required
            placeholder="e.g. Honeybadger - Tech Companies"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="w-full px-3.5 py-2 rounded-lg border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
          />
        </div>

        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1.5">
            Upload Leads CSV
          </label>
          <label className="flex flex-col items-center justify-center border-2 border-dashed border-slate-300 rounded-xl p-6 cursor-pointer hover:border-blue-400 hover:bg-blue-50/30 transition-colors">
            <FileSpreadsheet className="w-8 h-8 text-slate-400 mb-2" />
            <span className="text-sm font-medium text-slate-700">
              {csvFile ? csvFile.name : "Choose a Leads CSV file"}
            </span>
            <span className="text-xs text-slate-400 mt-1">
              {csvFile
                ? `${(csvFile.size / 1024).toFixed(1)} KB`
                : "Supports large CSVs (thousands of rows)"}
            </span>
            <input
              type="file"
              accept=".csv,text/csv"
              className="hidden"
              onChange={(e) => setCsvFile(e.target.files?.[0] || null)}
            />
          </label>
        </div>

        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1.5">
            Upload ICP (PDF)
          </label>
          <label className="flex flex-col items-center justify-center border-2 border-dashed border-slate-300 rounded-xl p-6 cursor-pointer hover:border-blue-400 hover:bg-blue-50/30 transition-colors">
            <FileText className="w-8 h-8 text-slate-400 mb-2" />
            <span className="text-sm font-medium text-slate-700">
              {icpFile ? icpFile.name : "Choose an ICP PDF file"}
            </span>
            <span className="text-xs text-slate-400 mt-1">
              {icpFile
                ? `${(icpFile.size / 1024).toFixed(1)} KB`
                : "PDF (or .txt) defining target companies & decision-makers"}
            </span>
            <input
              type="file"
              accept=".pdf,application/pdf,.txt"
              className="hidden"
              onChange={(e) => setIcpFile(e.target.files?.[0] || null)}
            />
          </label>
        </div>

        <div className="flex items-center justify-end gap-3 pt-2 border-t border-slate-100">
          <Link
            href="/"
            className="px-4 py-2 rounded-lg text-sm font-medium text-slate-600 hover:bg-slate-100"
          >
            Cancel
          </Link>
          <button
            type="submit"
            disabled={submitting}
            className="inline-flex items-center gap-2 px-5 py-2 rounded-lg bg-blue-600 text-white text-sm font-medium hover:bg-blue-700 disabled:opacity-60 transition-colors"
          >
            {submitting ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                Importing & Generating Prompts...
              </>
            ) : (
              <>
                <Upload className="w-4 h-4" />
                Create Campaign
              </>
            )}
          </button>
        </div>
      </form>
    </div>
  );
}
