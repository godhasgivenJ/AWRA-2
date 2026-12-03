import { Budget } from "./budget.ts";
import { caches } from "./cache.ts";
import { env, openrouterModelApproved } from "./env.ts";
import { AwraError, isAwraError } from "./errors.ts";

export type AiRequest = {
  system?: string; user: string; maxOutputTokens?: number; json?: boolean;
  timeoutMs?: number; signal?: AbortSignal;
};
export type AiResponse = {
  text: string; json?: unknown; provider: string; model: string;
  usage?: { input?: number; output?: number; total?: number };
  attempts: { provider: string; ok: boolean; code?: string }[];
};
type Fetch = typeof fetch;
type Raw = { text: string; usage?: AiResponse["usage"] };

type Provider = {
  id: "groq" | "gemini" | "openrouter";
  usable(): { ok: true; model: string } | { ok: false; reason: string };
  call(model: string, r: AiRequest, signal: AbortSignal, f: Fetch): Promise<Raw>;
};

const JSON_HINT = "\nRespond with a single valid JSON object only, no prose or code fences.";

function openAiCompat(id: "groq" | "openrouter", url: string, key: () => string, useResponseFormat: boolean): Provider["call"] {
  return async (model, r, signal, f) => {
    const messages = [
      ...(r.system || r.json ? [{ role: "system", content: (r.system ?? "") + (r.json ? JSON_HINT : "") }] : []),
      { role: "user", content: r.user },
    ];
    const isGroqReasoning = id === "groq" && /gpt-oss|deepseek-r1|qwen.*qwq/i.test(model);
    const maxTokens = isGroqReasoning ? Math.max(r.maxOutputTokens ?? 1024, 4096) : (r.maxOutputTokens ?? 1024);
    const payload: Record<string, unknown> = {
      model,
      messages,
      ...(id === "groq" ? { max_completion_tokens: maxTokens } : { max_tokens: maxTokens }),
      ...(isGroqReasoning ? { reasoning_effort: "low" } : {}),
      ...(r.json && useResponseFormat ? { response_format: { type: "json_object" } } : {}),
    };
    const res = await f(url, {
      method: "POST", signal,
      headers: { "content-type": "application/json", authorization: `Bearer ${key()}` },
      body: JSON.stringify(payload),
    });
    const body = await readJson(res, id);
    const text = body?.choices?.[0]?.message?.content;
    if (typeof text !== "string" || !text) throw new AwraError("PROVIDER_UNAVAILABLE", "Empty provider response", { provider: id });
    const u = body.usage;
    return { text, usage: u && { input: u.prompt_tokens, output: u.completion_tokens, total: u.total_tokens } };
  };
}

const PROVIDERS: Provider[] = [
  {
    id: "groq",
    usable: () => env.groqKey() ? { ok: true, model: env.groqModel() } : { ok: false, reason: "GROQ_API_KEY not set" },
    call: openAiCompat("groq", "https://api.groq.com/openai/v1/chat/completions", env.groqKey, true),
  },
  {
    id: "gemini",
    usable: () => !env.geminiKey() ? { ok: false, reason: "GEMINI_API_KEY not set" }
      : !env.geminiModel() ? { ok: false, reason: "GEMINI_MODEL not set (explicit free-tier model required)" }
      : { ok: true, model: env.geminiModel() },
    call: async (model, r, signal, f) => {
      const res = await f(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
        method: "POST", signal,
        headers: { "content-type": "application/json", "x-goog-api-key": env.geminiKey() },
        body: JSON.stringify({
          ...(r.system ? { systemInstruction: { parts: [{ text: r.system }] } } : {}),
          contents: [{ role: "user", parts: [{ text: r.user }] }],
          generationConfig: { maxOutputTokens: r.maxOutputTokens ?? 1024, ...(r.json ? { responseMimeType: "application/json" } : {}) },
        }),
      });
      const body = await readJson(res, "gemini");
      const text = body?.candidates?.[0]?.content?.parts?.map((p: { text?: string }) => p.text ?? "").join("");
      if (!text) throw new AwraError("PROVIDER_UNAVAILABLE", "Empty provider response", { provider: "gemini" });
      const u = body.usageMetadata;
      return { text, usage: u && { input: u.promptTokenCount, output: u.candidatesTokenCount, total: u.totalTokenCount } };
    },
  },
  {
    id: "openrouter",
    usable: () => !env.openrouterKey() ? { ok: false, reason: "OPENROUTER_API_KEY not set" }
      : !openrouterModelApproved() ? { ok: false, reason: "OPENROUTER_MODEL is not free-tier (FREE_TIER_ONLY)" }
      : { ok: true, model: env.openrouterModel() },
    call: openAiCompat("openrouter", "https://openrouter.ai/api/v1/chat/completions", env.openrouterKey, false),
  },
];

function parseRetryAfter(h: string | null): number | undefined {
  if (!h) return undefined;
  const s = Number(h);
  if (!Number.isNaN(s)) return Math.min(s * 1000, 600_000);
  const d = Date.parse(h);
  return Number.isNaN(d) ? undefined : Math.min(Math.max(d - Date.now(), 0), 600_000);
}

async function readJson(res: Response, provider: string) {
  if (!res.ok) {
    const retryAfterMs = parseRetryAfter(res.headers.get("retry-after"));
    const o = { provider, retryAfterMs, status: res.status };
    let detail = "";
    let hint = "";
    try {
      const j = await res.json();
      detail = JSON.stringify(j).toLowerCase();
      const msg = j?.error?.message ?? j?.message ?? "";
      if (typeof msg === "string" && msg) hint = ": " + msg.replace(/\s+/g, " ").slice(0, 160);
    } catch { /* ignore */ }
    if (res.status === 401 || res.status === 403) throw new AwraError("INVALID_CREDENTIALS", `${provider}: credentials rejected`, o);
    if (res.status === 402 || /quota|exhaust|insufficient|billing|credits/.test(detail) && res.status === 429)
      throw new AwraError("QUOTA_EXHAUSTED", `${provider}: quota exhausted`, o);
    if (res.status === 429) throw new AwraError("RATE_LIMITED", `${provider}: rate limited`, o);
    if (res.status === 404 || /model_decommissioned|model_not_found|does not exist/.test(detail))
      throw new AwraError("MODEL_UNAVAILABLE", `${provider}: model unavailable${hint}`, o);
    if (res.status === 400 && /json_validate_failed/.test(detail))
      throw new AwraError("PROVIDER_UNAVAILABLE", `${provider}: JSON output failed validation`, o);
    if (res.status === 408 || res.status === 425 || res.status >= 500) throw new AwraError("PROVIDER_UNAVAILABLE", `${provider}: temporarily unavailable`, o);
    throw new AwraError("INVALID_REQUEST", `${provider}: request rejected (${res.status})${hint}`, o);
  }
  try { return await res.json(); } catch { throw new AwraError("PROVIDER_UNAVAILABLE", `${provider}: malformed response`, { provider }); }
}

function parseJsonLoose(t: string): unknown {
  const s = t.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try { return JSON.parse(s); } catch {
    const a = s.indexOf("{"), b = s.lastIndexOf("}");
    if (a >= 0 && b > a) return JSON.parse(s.slice(a, b + 1));
    throw new Error("bad json");
  }
}

const COOLDOWN: Record<string, number> = {
  RATE_LIMITED: 60_000, QUOTA_EXHAUSTED: 3600_000, INVALID_CREDENTIALS: 3600_000,
  MODEL_UNAVAILABLE: 900_000, PROVIDER_UNAVAILABLE: 60_000, TIMEOUT: 60_000,
};
const FALLBACK_CODES = new Set(["RATE_LIMITED", "QUOTA_EXHAUSTED", "PROVIDER_UNAVAILABLE", "MODEL_UNAVAILABLE", "TIMEOUT", "INVALID_CREDENTIALS"]);

/** Try providers in priority order. Each attempt (including fallbacks) consumes AI budget first. */
export async function generate(r: AiRequest, budget: Budget, opts: { fetchImpl?: Fetch; providers?: string[] } = {}): Promise<AiResponse> {
  const f = opts.fetchImpl ?? fetch;
  const attempts: AiResponse["attempts"] = [];
  const skipped: string[] = [];
  let last: AwraError | undefined;

  for (const p of PROVIDERS) {
    if (opts.providers && !opts.providers.includes(p.id)) continue;
    const u = p.usable();
    if (!u.ok) { skipped.push(`${p.id}: ${u.reason}`); continue; }
    const cd = caches.availability.get(p.id);
    if (cd) { skipped.push(`${p.id}: cooling down (${cd.reason})`); continue; }

    budget.consume("ai"); // throws BUDGET_EXHAUSTED before exceeding limit
    budget.addEstimatedTokens((r.system?.length ?? 0) + r.user.length);

    const ctl = new AbortController();
    const onAbort = () => ctl.abort();
    budget.signal.addEventListener("abort", onAbort); r.signal?.addEventListener("abort", onAbort);
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; ctl.abort(); }, r.timeoutMs ?? 30_000);
    try {
      const raw = await p.call(u.model, r, ctl.signal, f);
      let json: unknown;
      if (r.json) {
        try { json = parseJsonLoose(raw.text); }
        catch { throw new AwraError("PROVIDER_UNAVAILABLE", `${p.id}: invalid JSON output`, { provider: p.id }); }
      }
      attempts.push({ provider: p.id, ok: true });
      budget.addUsage(raw.usage);
      return { text: raw.text, json, provider: p.id, model: u.model, usage: raw.usage, attempts };
    } catch (e) {
      let err: AwraError;
      if (isAwraError(e)) err = e;
      else if (budget.signal.aborted || r.signal?.aborted) err = new AwraError("CANCELLED", "Research cancelled");
      else if (timedOut) err = new AwraError("TIMEOUT", `${p.id}: request timed out`, { provider: p.id });
      else err = new AwraError("PROVIDER_UNAVAILABLE", `${p.id}: network failure`, { provider: p.id });
      attempts.push({ provider: p.id, ok: false, code: err.code });
      last = err;
      if (err.code === "CANCELLED" || err.code === "INVALID_REQUEST") throw err; // never retry invalid requests
      if (!FALLBACK_CODES.has(err.code)) throw err;
      caches.availability.set(p.id, { reason: err.code }, err.opts.retryAfterMs ?? COOLDOWN[err.code] ?? 60_000);
      budget.warnings.push(`AI provider ${p.id} failed (${err.code}); trying next provider`);
    } finally {
      clearTimeout(timer);
      budget.signal.removeEventListener("abort", onAbort); r.signal?.removeEventListener("abort", onAbort);
    }
  }
  if (last) throw new AwraError(last.code === "QUOTA_EXHAUSTED" || last.code === "RATE_LIMITED" ? last.code : "PROVIDER_UNAVAILABLE",
    `All AI providers failed. Last: ${last.message}`, { retryAfterMs: last.opts.retryAfterMs });
  throw new AwraError("MISSING_API_KEY", `No AI provider available. ${skipped.join("; ")}`);
}
