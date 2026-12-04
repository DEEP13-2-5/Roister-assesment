interface LlmConfig {
  provider: "gemini" | "openai";
  apiKey: string;
  model: string;
  baseUrl: string;
}

export function getLlmConfigSummary(): Pick<LlmConfig, "provider" | "model"> {
  const configuredModel = process.env.LLM_MODEL?.trim();
  const isOpenRouterModel =
    configuredModel === "openrouter/free" ||
    configuredModel === "liquid/lfm-3-1.7b:free";
  const provider =
    isOpenRouterModel || process.env.LLM_PROVIDER?.toLowerCase() !== "gemini"
      ? "openai"
      : "gemini";
  const model =
    configuredModel === "liquid/lfm-3-1.7b:free"
      ? "openrouter/free"
      : configuredModel ||
        (provider === "gemini" ? "gemini-2.5-flash" : "openrouter/free");

  return { provider, model };
}

function getLlmConfig(): LlmConfig {
  const apiKey = process.env.LLM_API_KEY?.trim() || "";
  if (!apiKey) {
    throw new Error(
      "LLM_API_KEY is not set. Please add your API key to .env.local or Vercel environment variables."
    );
  }
  const { provider, model } = getLlmConfigSummary();
  const baseUrl =
    process.env.LLM_BASE_URL?.trim() || "https://openrouter.ai/api/v1";

  return { provider, apiKey, model, baseUrl };
}

async function fetchWith429Retry(
  url: string,
  init: RequestInit
): Promise<Response> {
  for (let retry = 0; ; retry++) {
    const response = await fetch(url, init);
    if (response.status !== 429 || retry === 3) return response;
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
}

function parseJsonSafe<T>(rawText: string): T {
  let cleaned = rawText.trim();
  if (cleaned.startsWith("```")) {
    cleaned = cleaned.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
  }
  const firstBrace = cleaned.indexOf("{");
  const lastBrace = cleaned.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    cleaned = cleaned.slice(firstBrace, lastBrace + 1);
  }
  return JSON.parse(cleaned) as T;
}

function formatOpenAiCompatibleError(status: number, responseText: string): Error {
  if (status === 429) {
    const responseDetails = responseText.toLowerCase();

    if (
      responseDetails.includes("free-models-per-day") ||
      responseDetails.includes("openrouter_free_tier_daily")
    ) {
      return new Error(
        "OpenRouter's daily free-model limit has been reached. Wait for the daily reset or add credits, then resume this campaign. Completed progress is saved."
      );
    }

    return new Error(
      "The model provider rate limit was reached after three retries. Wait before resuming; completed progress is saved."
    );
  }

  return new Error(
    `OpenAI-compatible API error (${status}): ${responseText.slice(0, 1000)}`
  );
}

async function callChatJson<T>(systemPrompt: string, userPrompt: string): Promise<T> {
  const { provider, apiKey, model, baseUrl } = getLlmConfig();

  const runOnce = async (): Promise<T> => {
    if (provider === "gemini") {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
        model
      )}:generateContent?key=${encodeURIComponent(apiKey)}`;

      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          system_instruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: "user", parts: [{ text: userPrompt }] }],
          generationConfig: {
            responseMimeType: "application/json",
            temperature: 0.1,
          },
        }),
      });

      if (!res.ok) {
        const errText = await res.text();
        throw new Error(`Gemini API error (${res.status}): ${errText}`);
      }

      const data = await res.json();
      const text: string =
        data?.candidates?.[0]?.content?.parts?.[0]?.text || "{}";
      return parseJsonSafe<T>(text);
    }

    // OpenAI or OpenAI-compatible API
    const res = await fetchWith429Retry(
      `${baseUrl.replace(/\/$/, "")}/chat/completions`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          temperature: 0.1,
          response_format: { type: "json_object" },
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: userPrompt },
          ],
        }),
      }
    );

    if (!res.ok) {
      const errText = await res.text();
      throw formatOpenAiCompatibleError(res.status, errText);
    }

    const data = await res.json();
    const text: string = data?.choices?.[0]?.message?.content || "";
    if (!text.trim()) {
      throw new Error("LLM returned an empty response");
    }
    return parseJsonSafe<T>(text);
  };

  return await runOnce();
}

export async function generatePromptsFromIcp(icpText: string): Promise<{
  companyFitPrompt: string;
  titleFitPrompt: string;
}> {
  const systemPrompt = `You are a B2B outbound sales strategist. Given an Ideal Customer Profile (ICP) document, generate two clear, concise, actionable classification prompts:
1. companyFitPrompt: Instructions for evaluating whether a **prospect/target company** matches the ICP (considering the target industry, company size/employee count, target geography/location, and target segment). IMPORTANT: Do NOT require the prospect company to be the seller's own product (e.g. if the PDF describes the seller's product and who their target customers are, evaluate whether the prospect IS the target customer, NOT whether the prospect builds the seller's product).
2. titleFitPrompt: Instructions for evaluating whether a person's job title matches the target decision-makers/personas defined in the ICP.

Return JSON with exact keys: { "companyFitPrompt": string, "titleFitPrompt": string }.`;

  const userPrompt = `ICP Document:\n"""\n${icpText.slice(0, 15000)}\n"""`;

  const result = await callChatJson<{
    companyFitPrompt?: string;
    titleFitPrompt?: string;
  }>(systemPrompt, userPrompt);

  return {
    companyFitPrompt:
      result.companyFitPrompt ||
      "Evaluate if the company matches the target industry, employee headcount range, geography, and business model described in the ICP. Classify as fit or no_fit.",
    titleFitPrompt:
      result.titleFitPrompt ||
      "Evaluate if the lead's job title matches the target decision-makers and seniority levels described in the ICP. Classify as fit or no_fit.",
  };
}

export interface CompanyCandidate {
  key: string;
  name: string;
  domain: string;
  industry: string;
  size: string;
  location: string;
  description: string;
}

export interface FitDecision {
  fit: "fit" | "no_fit";
  reason: string;
}

export async function evaluateCompanyFitBatch(
  companyFitPrompt: string,
  icpText: string,
  companies: CompanyCandidate[]
): Promise<Map<string, FitDecision>> {
  const map = new Map<string, FitDecision>();
  if (companies.length === 0) return map;

  const indexed = companies.map((c, idx) => ({
    id: String(idx),
    name: c.name,
    domain: c.domain,
    industry: c.industry,
    size: c.size,
    location: c.location,
    description: c.description?.slice(0, 300) || "",
  }));

  const systemPrompt = `You are a lead qualification engine. Evaluate each company against the Company-Fit Prompt.
For each company, return "fit" or "no_fit" and a short 1-sentence reason.
Return JSON in this exact format:
{
  "results": [
    { "id": "0", "fit": "fit" | "no_fit", "reason": "<short reason>" }
  ]
}`;

  const userPrompt = `Company-Fit Prompt:
${companyFitPrompt}

Companies to evaluate:
${JSON.stringify(indexed)}`;

  const data = await callChatJson<{
    results?: Array<{ id?: string | number; key?: string; fit: string; reason?: string }>;
  }>(systemPrompt, userPrompt);

  const list = Array.isArray(data) ? data : data.results || [];
  for (const item of list) {
    const idx = Number(item.id ?? item.key);
    const candidate = Number.isInteger(idx) ? companies[idx] : undefined;
    if (!candidate) continue;
    const normalizedFit: "fit" | "no_fit" =
      String(item.fit).toLowerCase().trim() === "fit" ? "fit" : "no_fit";
    map.set(candidate.key, {
      fit: normalizedFit,
      reason: item.reason || "",
    });
  }

  for (const c of companies) {
    if (!map.has(c.key)) {
      map.set(c.key, { fit: "no_fit", reason: "Not returned by evaluator" });
    }
  }

  return map;
}

export interface TitleCandidate {
  key: string;
  title: string;
}

export async function evaluateTitleFitBatch(
  titleFitPrompt: string,
  icpText: string,
  titles: TitleCandidate[]
): Promise<Map<string, FitDecision>> {
  const map = new Map<string, FitDecision>();
  if (titles.length === 0) return map;

  const indexed = titles.map((t, idx) => ({
    id: String(idx),
    title: t.title,
  }));

  const systemPrompt = `You are a lead qualification engine. Evaluate each job title against the Title-Fit Prompt and ICP context.
For each job title, return "fit" or "no_fit" and a short 1-sentence reason.
Return JSON in this exact format:
{
  "results": [
    { "id": "0", "fit": "fit" | "no_fit", "reason": "<short reason>" }
  ]
}`;

  const userPrompt = `Title-Fit Prompt:
${titleFitPrompt}

ICP Context (excerpt):
${icpText.slice(0, 4000)}

Job titles to evaluate:
${JSON.stringify(indexed, null, 2)}`;

  const data = await callChatJson<{
    results?: Array<{ id?: string | number; key?: string; fit: string; reason?: string }>;
  }>(systemPrompt, userPrompt);

  const list = Array.isArray(data) ? data : data.results || [];
  for (const item of list) {
    const idx = Number(item.id ?? item.key);
    const candidate = Number.isInteger(idx) ? titles[idx] : undefined;
    if (!candidate) continue;
    const normalizedFit: "fit" | "no_fit" =
      String(item.fit).toLowerCase().trim() === "fit" ? "fit" : "no_fit";
    map.set(candidate.key, {
      fit: normalizedFit,
      reason: item.reason || "",
    });
  }

  for (const t of titles) {
    if (!map.has(t.key)) {
      map.set(t.key, { fit: "no_fit", reason: "Not returned by evaluator" });
    }
  }

  return map;
}
