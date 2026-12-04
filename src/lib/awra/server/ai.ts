import { Budget } from "./budget.ts";
import { caches, providerHealth } from "./cache.ts";
import { configFingerprint, env, openrouterModelApproved, verifyGeminiModel, verifyGroqModel } from "./env.ts";
import { AwraError, isAwraError, sanitizeErrorText, type ErrorCode } from "./errors.ts";

export type ProviderId = "gemini" | "groq" | "openrouter";

export type AiAttempt = {
  attempt: number;
  provider: ProviderId;
  model: string;
  ok: boolean;
  code?: string;
  status?: number;
  providerCode?: string;
  invalidField?: string;
  message?: string;
  latencyMs?: number;
};

export type AiRequest = {
  system?: string;
  user: string;
  /** Optional provider-aware prompt builder (e.g. compacts input for Groq's 8,000 TPM free-tier ceiling). */
  userForProvider?: (ctx: { provider: ProviderId; model: string; maxInputChars: number }) => string;
  maxOutputTokens?: number;
  json?: boolean;
  /** Optional simplified shallow JSON Schema for Gemini `responseJsonSchema` controlled generation. */
  geminiJsonSchema?: Record<string, unknown>;
  timeoutMs?: number;
  signal?: AbortSignal;
};

export type AiResponse = {
  text: string;
  json?: unknown;
  provider: ProviderId;
  model: string;
  truncated?: boolean;
  usage?: { input?: number; output?: number; total?: number };
  attempts: AiAttempt[];
};

type Fetch = typeof fetch;
type Raw = {
  text: string;
  truncated?: boolean;
  usage?: AiResponse["usage"];
};

type CandidateRoute = {
  slotId: string;
  provider: ProviderId;
  label: string;
  usable(): { ok: true; model: string; secret: string } | { ok: false; reason: string };
  maxInputChars: number;
  maxOutputCap: number;
  call(model: string, r: AiRequest, userPrompt: string, plainJsonFallback: boolean, signal: AbortSignal, f: Fetch): Promise<Raw>;
};

const JSON_HINT = "\nRespond with a single valid JSON object only, with no markdown code fences or commentary.";

const COOLDOWN_MS = {
  MODEL_OVERLOAD: 5 * 60_000,      // 5-minute model overload cooldown
  PROVIDER_OUTAGE: 10 * 60_000,    // 10-minute provider-wide outage cooldown
  RATE_LIMIT_DEFAULT: 60_000,      // 1-minute default when Retry-After header is absent
} as const;

/** Milliseconds until next daily quota reset (next midnight America/Los_Angeles for Gemini/Groq, bounded 1h..24h). */
function msUntilDailyReset(): number {
  const now = new Date();
  const utcMidnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 8, 0, 0); // 00:00 PST / 08:00 UTC
  const diff = utcMidnight - now.getTime();
  const wrapped = diff <= 0 ? diff + 24 * 3600_000 : diff;
  return Math.max(3600_000, Math.min(24 * 3600_000, wrapped));
}

function parseRetryAfter(h: string | null, bodyRetryDelay?: string): number | undefined {
  if (h) {
    const s = Number(h);
    if (!Number.isNaN(s) && s > 0) return Math.min(s * 1000, 3600_000);
    const d = Date.parse(h);
    if (!Number.isNaN(d)) return Math.min(Math.max(d - Date.now(), 1000), 3600_000);
  }
  if (bodyRetryDelay) {
    const m = /^(\d+(?:\.\d+)?)s$/i.exec(bodyRetryDelay.trim());
    if (m) return Math.min(Math.ceil(Number(m[1]) * 1000), 3600_000);
  }
  return undefined;
}

/** Extract sanitized upstream error code, message, invalid field, retry delay, and scope. */
function extractUpstreamError(j: unknown): {
  providerCode?: string;
  message?: string;
  invalidField?: string;
  retryDelay?: string;
  detailText: string;
} {
  if (!j || typeof j !== "object") return { detailText: "" };
  const root = j as Record<string, unknown>;
  const errObj = (root.error && typeof root.error === "object" ? root.error : root) as Record<string, unknown>;
  const rawMsg = typeof errObj.message === "string" ? errObj.message : typeof root.message === "string" ? root.message : "";
  const rawCode =
    typeof errObj.status === "string"
      ? errObj.status
      : typeof errObj.code === "string" || typeof errObj.code === "number"
        ? String(errObj.code)
        : typeof errObj.type === "string"
          ? errObj.type
          : undefined;

  let invalidField = typeof errObj.param === "string" ? errObj.param : undefined;
  let retryDelay: string | undefined;

  if (Array.isArray(errObj.details)) {
    for (const d of errObj.details) {
      if (!d || typeof d !== "object") continue;
      const rec = d as Record<string, unknown>;
      if (typeof rec.retryDelay === "string") retryDelay = rec.retryDelay;
      if (Array.isArray(rec.fieldViolations) && rec.fieldViolations[0] && typeof rec.fieldViolations[0] === "object") {
        const fv = rec.fieldViolations[0] as Record<string, unknown>;
        if (!invalidField && typeof fv.field === "string") invalidField = fv.field;
      }
    }
  }
  if (!invalidField && rawMsg) {
    const fieldMatch =
      /(?:Invalid JSON payload received\. Unknown name|Unknown field|invalid[\s_]+parameter|unsupported parameter|field)\s*["'`]?([A-Za-z0-9_.\[\]]+)["'`]?/i.exec(
        rawMsg,
      );
    if (fieldMatch?.[1]) invalidField = fieldMatch[1];
  }

  let detailText = "";
  try {
    detailText = sanitizeErrorText(JSON.stringify(j), 600).toLowerCase();
  } catch {
    detailText = "";
  }

  return {
    providerCode: rawCode ? sanitizeErrorText(rawCode, 80) : undefined,
    message: rawMsg ? sanitizeErrorText(rawMsg, 200) : undefined,
    invalidField: invalidField ? sanitizeErrorText(invalidField, 100) : undefined,
    retryDelay,
    detailText,
  };
}

async function readProviderJson(res: Response, provider: ProviderId, model: string, attempt: number): Promise<Record<string, unknown>> {
  if (!res.ok) {
    let parsedBody: unknown = null;
    try {
      parsedBody = await res.json();
    } catch {
      try {
        const txt = await res.text();
        if (txt) parsedBody = { message: txt.slice(0, 240) };
      } catch { /* ignore */ }
    }
    const up = extractUpstreamError(parsedBody);
    const retryAfterMs = parseRetryAfter(res.headers.get("retry-after"), up.retryDelay);
    const hint = up.message ? `: ${up.message}` : "";
    const meta = {
      provider,
      model,
      status: res.status,
      providerCode: up.providerCode,
      invalidField: up.invalidField,
      attempt,
      retryAfterMs,
    };
    const dt = up.detailText;
    const codeStr = (up.providerCode ?? "").toUpperCase();

    // 1. Credentials / permission errors -> provider-wide
    if (res.status === 401 || res.status === 403 || /api_key_invalid|invalid_api_key|permission_denied|unauthenticated/.test(dt)) {
      throw new AwraError("INVALID_CREDENTIALS", `${provider} (${model}): credentials rejected${hint}`, { ...meta, scope: "provider" });
    }

    // 2. Request / token-per-minute payload size limit (e.g. Groq 413 or 400/429 TPM request-too-large)
    if (
      res.status === 413 ||
      (/request too large|context_length_exceeded|maximum context length|prompt is too long|reduce your prompt/.test(dt) &&
        (res.status === 400 || res.status === 429))
    ) {
      throw new AwraError("REQUEST_TOO_LARGE", `${provider} (${model}): request exceeded model token limit${hint}`, { ...meta, scope: "model" });
    }

    // 3. Model not found / unsupported / decommissioned -> model-specific disable
    if (
      res.status === 404 ||
      codeStr === "NOT_FOUND" ||
      /model_decommissioned|model_not_found|does not exist|not found for api version|not supported for generatecontent/.test(dt)
    ) {
      throw new AwraError("MODEL_UNAVAILABLE", `${provider} (${model}): model unavailable${hint}`, { ...meta, scope: "model" });
    }

    // 4. High demand / model overload (Gemini 503 UNAVAILABLE with MODEL_OVERLOADED / HIGH_DEMAND vs provider-wide 503 SERVICE_UNAVAILABLE)
    if (res.status === 503 || res.status === 529 || /model_overloaded|high_demand|experiencing high demand|overloaded/.test(dt)) {
      const isModelSpecific =
        /model_overloaded|high_demand|this model is currently experiencing high demand|model .* is overloaded/.test(dt) &&
        !/service_unavailable|backend error|internal/.test(dt);
      throw new AwraError(
        isModelSpecific ? "MODEL_OVERLOADED" : "PROVIDER_UNAVAILABLE",
        `${provider} (${model}): ${isModelSpecific ? "model experiencing high demand" : "service unavailable"}${hint}`,
        { ...meta, providerCode: up.providerCode || (isModelSpecific ? "MODEL_OVERLOADED" : "SERVICE_UNAVAILABLE"), scope: isModelSpecific ? "model" : "provider" },
      );
    }

    // 5. Quota exhaustion vs Rate limits (402 / 429 / RESOURCE_EXHAUSTED)
    if (res.status === 402 || res.status === 429 || codeStr === "RESOURCE_EXHAUSTED") {
      const isDaily =
        res.status === 402 ||
        /perday|per_day|requests_per_day|tokens_per_day|daily|billing|credits|insufficient_quota|plan and billing/.test(dt);
      const isModelScopedQuota =
        provider === "gemini" && /generaterequestsperdayperprojectpermodel|permodel/.test(dt.replace(/[^a-z]/g, ""));
      if (isDaily || (/quota|resource_exhausted/.test(dt) && !retryAfterMs)) {
        throw new AwraError("QUOTA_EXHAUSTED", `${provider} (${model}): quota exhausted${hint}`, {
          ...meta,
          providerCode: up.providerCode || "RESOURCE_EXHAUSTED",
          scope: provider === "gemini" && !isModelScopedQuota ? "provider" : "model",
          dailyQuota: isDaily,
        });
      }
      throw new AwraError("RATE_LIMITED", `${provider} (${model}): rate limited${hint}`, {
        ...meta,
        scope: provider === "gemini" && !isModelScopedQuota ? "provider" : "model",
      });
    }

    // 6. Transient upstream server / timeout statuses -> provider-wide
    if (res.status === 408 || res.status === 425 || res.status >= 500) {
      throw new AwraError("PROVIDER_UNAVAILABLE", `${provider} (${model}): temporarily unavailable (${res.status})${hint}`, {
        ...meta,
        scope: "provider",
      });
    }

    // 7. Groq / OpenRouter JSON validation failure on structured output -> model/request incompatibility
    if (res.status === 400 && /json_validate_failed|failed to generate json/.test(dt)) {
      throw new AwraError("INVALID_REQUEST", `${provider} (${model}): structured JSON generation rejected${hint}`, {
        ...meta,
        invalidField: up.invalidField ?? "response_format",
        scope: "model",
      });
    }

    // 8. Other 4xx INVALID_REQUEST (preserve exact provider, model, status, code, invalidField, message)
    throw new AwraError("INVALID_REQUEST", `${provider} (${model}): request rejected (${res.status})${hint}`, {
      ...meta,
      scope: "model",
    });
  }

  try {
    return (await res.json()) as Record<string, unknown>;
  } catch {
    throw new AwraError("PROVIDER_UNAVAILABLE", `${provider} (${model}): malformed JSON response from API`, {
      provider,
      model,
      attempt,
      scope: "provider",
    });
  }
}

/** Provider-specific adapter: Google Gemini (`v1beta` `generateContent`). */
async function callGemini(
  model: string,
  r: AiRequest,
  userPrompt: string,
  plainJsonFallback: boolean,
  signal: AbortSignal,
  f: Fetch,
  attempt: number,
): Promise<Raw> {
  const maxOutputTokens = Math.min(Math.max(r.maxOutputTokens ?? 1500, 256), 16_384);
  const useSchema =
    !!r.json &&
    !!r.geminiJsonSchema &&
    !plainJsonFallback &&
    !caches.schemaCompat.get(`gemini:${model}`);

  const generationConfig: Record<string, unknown> = {
    maxOutputTokens,
    temperature: 0.2,
    ...(r.json ? { responseMimeType: "application/json" } : {}),
    ...(useSchema ? { responseJsonSchema: r.geminiJsonSchema } : {}),
  };

  const systemText = [r.system ?? "", r.json && !useSchema ? JSON_HINT.trim() : ""].filter(Boolean).join("\n");
  const payload: Record<string, unknown> = {
    ...(systemText ? { systemInstruction: { parts: [{ text: systemText }] } } : {}),
    contents: [{ role: "user", parts: [{ text: userPrompt }] }],
    generationConfig,
  };

  const res = await f(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
    {
      method: "POST",
      signal,
      headers: { "content-type": "application/json", "x-goog-api-key": env.geminiKey() },
      body: JSON.stringify(payload),
    },
  );
  const body = await readProviderJson(res, "gemini", model, attempt);
  const candidates = Array.isArray(body.candidates) ? (body.candidates as Record<string, unknown>[]) : [];
  const first = candidates[0];
  const finishReason = typeof first?.finishReason === "string" ? first.finishReason : "";
  const content = first?.content as { parts?: Array<{ text?: string; thought?: boolean }> } | undefined;
  const parts = Array.isArray(content?.parts) ? content!.parts : [];
  // Filter out internal thought parts (`thought: true`) so JSON parsing receives only model output text
  const visibleParts = parts.filter((p) => !p?.thought);
  const text = (visibleParts.length ? visibleParts : parts).map((p) => p?.text ?? "").join("");

  if (!text) {
    const blockReason = (body.promptFeedback as { blockReason?: string } | undefined)?.blockReason ?? finishReason;
    throw new AwraError(
      "PROVIDER_UNAVAILABLE",
      `gemini (${model}): empty candidate response${blockReason ? ` (${blockReason})` : ""}`,
      { provider: "gemini", model, attempt, scope: "model" },
    );
  }
  const u = body.usageMetadata as { promptTokenCount?: number; candidatesTokenCount?: number; totalTokenCount?: number } | undefined;
  return {
    text,
    truncated: finishReason === "MAX_TOKENS",
    usage: u && { input: u.promptTokenCount, output: u.candidatesTokenCount, total: u.totalTokenCount },
  };
}

/** Provider-specific adapter: Groq (`openai/gpt-oss-120b` with 8,000 TPM free-tier awareness). */
async function callGroq(
  model: string,
  r: AiRequest,
  userPrompt: string,
  plainJsonFallback: boolean,
  signal: AbortSignal,
  f: Fetch,
  attempt: number,
): Promise<Raw> {
  const isReasoning = /gpt-oss|deepseek-r1|qwen.*qwq/i.test(model);
  // Keep input + max_completion_tokens comfortably within Groq's free-tier TPM/completion limits
  const estInputTokens = Math.ceil(((r.system?.length ?? 0) + userPrompt.length) / 3.8);
  const safeHeadroom = env.freeTierOnly() && /gpt-oss-120b/i.test(model)
    ? Math.max(1200, Math.min(4200, 7600 - estInputTokens))
    : 6000;
  const requested = r.maxOutputTokens ?? 1500;
  const maxTokens = Math.min(isReasoning ? Math.max(requested, 2400) : requested, safeHeadroom);
  const useJsonObject = !!r.json && !plainJsonFallback && !caches.schemaCompat.get(`groq:${model}`);

  const messages = [
    ...(r.system || r.json
      ? [{ role: "system", content: (r.system ?? "") + (r.json ? JSON_HINT : "") }]
      : []),
    { role: "user", content: userPrompt },
  ];

  const payload: Record<string, unknown> = {
    model,
    messages,
    temperature: 0.2,
    max_completion_tokens: maxTokens,
    ...(isReasoning ? { reasoning_effort: "low" } : {}),
    ...(useJsonObject ? { response_format: { type: "json_object" } } : {}),
  };

  const res = await f("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    signal,
    headers: { "content-type": "application/json", authorization: `Bearer ${env.groqKey()}` },
    body: JSON.stringify(payload),
  });
  const body = await readProviderJson(res, "groq", model, attempt);
  const choice = Array.isArray(body.choices) ? (body.choices[0] as Record<string, unknown> | undefined) : undefined;
  const msg = choice?.message as { content?: unknown } | undefined;
  const text = typeof msg?.content === "string" ? msg.content : "";
  if (!text) {
    throw new AwraError("PROVIDER_UNAVAILABLE", `groq (${model}): empty completion response`, {
      provider: "groq",
      model,
      attempt,
      scope: "model",
    });
  }
  const u = body.usage as { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number } | undefined;
  return {
    text,
    truncated: choice?.finish_reason === "length",
    usage: u && { input: u.prompt_tokens, output: u.completion_tokens, total: u.total_tokens },
  };
}

/** Provider-specific adapter: OpenRouter Free (`openrouter/free` zero-cost router). */
async function callOpenRouter(
  model: string,
  r: AiRequest,
  userPrompt: string,
  _plainJsonFallback: boolean,
  signal: AbortSignal,
  f: Fetch,
  attempt: number,
): Promise<Raw> {
  const maxTokens = Math.min(Math.max(r.maxOutputTokens ?? 1500, 256), 6000);
  const messages = [
    ...(r.system || r.json
      ? [{ role: "system", content: (r.system ?? "") + (r.json ? JSON_HINT : "") }]
      : []),
    { role: "user", content: userPrompt },
  ];
  const payload: Record<string, unknown> = {
    model,
    messages,
    temperature: 0.2,
    max_tokens: maxTokens,
  };
  const res = await f("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    signal,
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${env.openrouterKey()}`,
      "x-title": "AWRA Research Assistant",
    },
    body: JSON.stringify(payload),
  });
  const body = await readProviderJson(res, "openrouter", model, attempt);
  const choice = Array.isArray(body.choices) ? (body.choices[0] as Record<string, unknown> | undefined) : undefined;
  const msg = choice?.message as { content?: unknown } | undefined;
  const text = typeof msg?.content === "string" ? msg.content : "";
  if (!text) {
    throw new AwraError("PROVIDER_UNAVAILABLE", `openrouter (${model}): empty completion response`, {
      provider: "openrouter",
      model,
      attempt,
      scope: "provider",
    });
  }
  const u = body.usage as { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number } | undefined;
  return {
    text,
    truncated: choice?.finish_reason === "length",
    usage: u && { input: u.prompt_tokens, output: u.completion_tokens, total: u.total_tokens },
  };
}

/** Traffic-aware priority chain: Gemini 3.8 Flash -> Gemini 3.8 Flash-Lite (verified/skipped) -> Gemini 3.5 Flash-Lite -> Groq GPT-OSS 120B -> OpenRouter Free. */
function buildRoutes(): CandidateRoute[] {
  return [
    {
      slotId: "gemini_primary",
      provider: "gemini",
      label: "Gemini Primary",
      maxInputChars: 48_000,
      maxOutputCap: 16_384,
      usable: () => {
        const key = env.geminiKey();
        if (!key) return { ok: false, reason: "GEMINI_API_KEY not set" };
        const check = verifyGeminiModel(env.geminiModel());
        return check.ok ? { ok: true, model: check.model, secret: key } : check;
      },
      call: (model, r, prompt, plain, sig, f) => callGemini(model, r, prompt, plain, sig, f, 0),
    },
    {
      slotId: "gemini_flash_lite_next",
      provider: "gemini",
      label: "Gemini 3.8 Flash-Lite",
      maxInputChars: 40_000,
      maxOutputCap: 12_288,
      usable: () => {
        const key = env.geminiKey();
        if (!key) return { ok: false, reason: "GEMINI_API_KEY not set" };
        const check = verifyGeminiModel(env.geminiFlashLiteModel());
        return check.ok ? { ok: true, model: check.model, secret: key } : check;
      },
      call: (model, r, prompt, plain, sig, f) => callGemini(model, r, prompt, plain, sig, f, 0),
    },
    {
      slotId: "gemini_fallback",
      provider: "gemini",
      label: "Gemini 3.5 Flash-Lite",
      maxInputChars: 40_000,
      maxOutputCap: 12_288,
      usable: () => {
        const key = env.geminiKey();
        if (!key) return { ok: false, reason: "GEMINI_API_KEY not set" };
        const check = verifyGeminiModel(env.geminiFallbackModel());
        return check.ok ? { ok: true, model: check.model, secret: key } : check;
      },
      call: (model, r, prompt, plain, sig, f) => callGemini(model, r, prompt, plain, sig, f, 0),
    },
    {
      slotId: "groq",
      provider: "groq",
      label: "Groq GPT-OSS 120B",
      maxInputChars: 13_500, // ~3,500 tokens so prompt + completion fits within Groq's 8,000 TPM free-tier limit
      maxOutputCap: 4_200,
      usable: () => {
        const key = env.groqKey();
        if (!key) return { ok: false, reason: "GROQ_API_KEY not set" };
        const check = verifyGroqModel(env.groqModel());
        return check.ok ? { ok: true, model: check.model, secret: key } : check;
      },
      call: (model, r, prompt, plain, sig, f) => callGroq(model, r, prompt, plain, sig, f, 0),
    },
    {
      slotId: "openrouter",
      provider: "openrouter",
      label: "OpenRouter Free",
      maxInputChars: 28_000,
      maxOutputCap: 6_000,
      usable: () => {
        const key = env.openrouterKey();
        if (!key) return { ok: false, reason: "OPENROUTER_API_KEY not set" };
        const m = env.openrouterModel();
        if (!openrouterModelApproved(m)) return { ok: false, reason: "OPENROUTER_MODEL is not free-tier (FREE_TIER_ONLY)" };
        return { ok: true, model: m, secret: key };
      },
      call: (model, r, prompt, plain, sig, f) => callOpenRouter(model, r, prompt, plain, sig, f, 0),
    },
  ];
}

export function parseJsonLoose(t: string): unknown {
  // Strip reasoning `<think>...</think>` blocks and markdown code fences returned by free/reasoning models
  const stripped = t
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();
  try {
    return JSON.parse(stripped);
  } catch {
    const a = stripped.indexOf("{");
    const b = stripped.lastIndexOf("}");
    if (a >= 0 && b > a) return JSON.parse(stripped.slice(a, b + 1));
    throw new Error("bad json");
  }
}

function recordCircuitFailure(route: CandidateRoute, model: string, secret: string, err: AwraError, latencyMs: number) {
  const providerKey = `${route.provider}:*`;
  const modelKey = `${route.provider}:${model}`;
  const credTag = configFingerprint(secret);
  const modelTag = configFingerprint(secret, model);

  if (err.code === "INVALID_CREDENTIALS") {
    providerHealth.recordFailure({
      key: providerKey,
      provider: route.provider,
      category: err.code,
      disableUntilConfigChange: true,
      latencyMs,
      configTag: credTag,
    });
    caches.availability.set(route.provider, { reason: err.code }, 3600_000);
    return;
  }

  if (err.code === "MODEL_UNAVAILABLE") {
    providerHealth.recordFailure({
      key: modelKey,
      provider: route.provider,
      model,
      category: err.code,
      disableUntilConfigChange: true,
      latencyMs,
      configTag: modelTag,
    });
    return;
  }

  if (err.code === "MODEL_OVERLOADED") {
    const cd = err.opts.retryAfterMs ?? COOLDOWN_MS.MODEL_OVERLOAD;
    providerHealth.recordFailure({ key: modelKey, provider: route.provider, model, category: "MODEL_OVERLOADED", cooldownMs: cd, latencyMs });
    return;
  }

  if (err.code === "QUOTA_EXHAUSTED") {
    const cd = err.opts.retryAfterMs ?? (err.opts.dailyQuota ? msUntilDailyReset() : COOLDOWN_MS.PROVIDER_OUTAGE);
    const key = err.opts.scope === "provider" ? providerKey : modelKey;
    providerHealth.recordFailure({ key, provider: route.provider, model: err.opts.scope === "provider" ? undefined : model, category: "QUOTA_EXHAUSTED", cooldownMs: cd, latencyMs });
    if (err.opts.scope === "provider" || route.provider !== "gemini") caches.availability.set(route.provider, { reason: err.code }, cd);
    return;
  }

  if (err.code === "RATE_LIMITED") {
    const cd = err.opts.retryAfterMs ?? COOLDOWN_MS.RATE_LIMIT_DEFAULT;
    const key = err.opts.scope === "provider" ? providerKey : modelKey;
    providerHealth.recordFailure({ key, provider: route.provider, model: err.opts.scope === "provider" ? undefined : model, category: "RATE_LIMITED", cooldownMs: cd, latencyMs });
    if (err.opts.scope === "provider" || route.provider !== "gemini") caches.availability.set(route.provider, { reason: err.code }, cd);
    return;
  }

  if (err.code === "TIMEOUT" || err.code === "PROVIDER_UNAVAILABLE") {
    const isProviderWide = err.opts.scope === "provider" || err.code === "TIMEOUT";
    const cd = err.opts.retryAfterMs ?? (isProviderWide ? COOLDOWN_MS.PROVIDER_OUTAGE : COOLDOWN_MS.MODEL_OVERLOAD);
    const key = isProviderWide ? providerKey : modelKey;
    providerHealth.recordFailure({
      key,
      provider: route.provider,
      model: isProviderWide ? undefined : model,
      category: err.opts.providerCode ?? err.code,
      cooldownMs: cd,
      latencyMs,
    });
    if (isProviderWide || route.provider !== "gemini") caches.availability.set(route.provider, { reason: err.code }, cd);
  }
}

function isSchemaParamError(err: AwraError): boolean {
  if (err.code !== "INVALID_REQUEST") return false;
  const hay = `${err.message} ${err.opts.invalidField ?? ""}`.toLowerCase();
  return /responsejsonschema|response_json_schema|responseschema|response_schema|response_format|json_validate_failed|schema|reasoning_effort/.test(hay);
}

/**
 * Traffic-aware sequential AI execution across verified free-tier models.
 * - Never makes probe calls or parallel provider calls.
 * - Every network attempt calls `budget.consume("ai")` first.
 * - Reserves attempts for Groq & OpenRouter so Gemini failures never starve fallback providers.
 */
export async function generate(
  r: AiRequest,
  budget: Budget,
  opts: { fetchImpl?: Fetch; providers?: string[] } = {},
): Promise<AiResponse> {
  const f = opts.fetchImpl ?? fetch;
  const routes = buildRoutes();
  const attempts: AiAttempt[] = [];
  const skipped: string[] = [];
  const triedProviderModels = new Set<string>();
  let last: AwraError | undefined;
  let skipAllGemini = false;
  let geminiAttemptsUsed = 0;

  // Count how many non-Gemini fallback providers (Groq, OpenRouter) are currently configured & healthy
  const healthyNonGemini = routes.filter((rt) => {
    if (rt.provider === "gemini") return false;
    if (opts.providers && !opts.providers.includes(rt.provider)) return false;
    const u = rt.usable();
    if (!u.ok) return false;
    if (caches.availability.get(rt.provider)) return false;
    if (providerHealth.isBlocked(`${rt.provider}:*`, configFingerprint(u.secret)).blocked) return false;
    if (providerHealth.isBlocked(`${rt.provider}:${u.model}`, configFingerprint(u.secret, u.model)).blocked) return false;
    return true;
  }).length;

  for (const route of routes) {
    if (opts.providers && !opts.providers.includes(route.provider)) continue;
    if (route.provider === "gemini" && skipAllGemini) {
      skipped.push(`${route.label}: skipped due to provider-wide Gemini unavailability`);
      continue;
    }

    const u = route.usable();
    if (!u.ok) {
      skipped.push(`${route.label}: ${u.reason}`);
      continue;
    }

    const pmKey = `${route.provider}:${u.model}`;
    if (triedProviderModels.has(pmKey)) continue;

    // Check legacy availability cache + circuit-breaker health cache
    const legacyCd = caches.availability.get(route.provider);
    if (legacyCd && (route.provider !== "gemini" || providerHealth.isBlocked("gemini:*", configFingerprint(u.secret)).blocked)) {
      skipped.push(`${route.provider} (${u.model}): cooling down (${legacyCd.reason})`);
      continue;
    }
    const provBlock = providerHealth.isBlocked(`${route.provider}:*`, configFingerprint(u.secret));
    if (provBlock.blocked) {
      skipped.push(`${route.provider} (${u.model}): provider ${provBlock.reason}`);
      if (route.provider === "gemini") skipAllGemini = true;
      continue;
    }
    const modelBlock = providerHealth.isBlocked(pmKey, configFingerprint(u.secret, u.model));
    if (modelBlock.blocked) {
      skipped.push(`${route.provider} (${u.model}): model ${modelBlock.reason}`);
      continue;
    }

    // Reserve at least 1 attempt for healthy Groq/OpenRouter when Gemini has already spent an attempt
    const remainingBudget = budget.limits.ai - budget.used.ai;
    if (route.provider === "gemini" && geminiAttemptsUsed >= 1 && healthyNonGemini > 0 && remainingBudget <= 1) {
      skipped.push(`${route.label} (${u.model}): skipped to preserve remaining budget for Groq/OpenRouter fallback`);
      continue;
    }

    triedProviderModels.add(pmKey);

    // Allow at most 1 plain-JSON compatibility retry on the same model ONLY if schema parameter was rejected AND no other healthy providers exist
    for (const plainJsonFallback of [false, true]) {
      if (plainJsonFallback && (!r.json || healthyNonGemini > 0)) break;

      budget.consume("ai"); // throws BUDGET_EXHAUSTED before exceeding limit
      if (route.provider === "gemini") geminiAttemptsUsed++;
      const attemptNo = budget.used.ai;
      const userPrompt = r.userForProvider
        ? r.userForProvider({ provider: route.provider, model: u.model, maxInputChars: route.maxInputChars })
        : r.user;
      budget.addEstimatedTokens((r.system?.length ?? 0) + userPrompt.length);

      const ctl = new AbortController();
      const onAbort = () => ctl.abort();
      budget.signal.addEventListener("abort", onAbort);
      r.signal?.addEventListener("abort", onAbort);
      let timedOut = false;
      // Bound AI timeout dynamically by provider characteristics, target output size, and remaining job time
      // (reserving headroom so a slow Gemini attempt can fall back to Groq before the overall job deadline).
      const modelBaseTimeout =
        route.provider === "groq"
          ? 28_000
          : route.provider === "openrouter"
            ? 34_000
            : Math.min(48_000, 26_000 + Math.round(((r.maxOutputTokens ?? 4000) / 1000) * 1_600));
      const requestedTimeout = r.timeoutMs ? Math.min(r.timeoutMs, modelBaseTimeout) : modelBaseTimeout;
      const remJob = budget.remainingJobMs();
      const hasFallbackLeft = route.provider === "gemini" && healthyNonGemini > 0 && budget.limits.ai - budget.used.ai >= 1;
      const jobCap = Number.isFinite(remJob)
        ? Math.max(8_000, hasFallbackLeft ? Math.floor((remJob - 3_000) * 0.58) : remJob - 2_500)
        : requestedTimeout;
      const timeoutMs = Math.max(6_000, Math.min(requestedTimeout, jobCap));
      const timer = setTimeout(() => {
        timedOut = true;
        ctl.abort();
      }, timeoutMs);
      const startedAt = Date.now();

      try {
        const raw =
          route.provider === "gemini"
            ? await callGemini(u.model, r, userPrompt, plainJsonFallback, ctl.signal, f, attemptNo)
            : route.provider === "groq"
              ? await callGroq(u.model, r, userPrompt, plainJsonFallback, ctl.signal, f, attemptNo)
              : await callOpenRouter(u.model, r, userPrompt, plainJsonFallback, ctl.signal, f, attemptNo);
        const latencyMs = Date.now() - startedAt;

        let json: unknown;
        if (r.json) {
          try {
            json = parseJsonLoose(raw.text);
          } catch {
            throw new AwraError("PROVIDER_UNAVAILABLE", `${route.provider} (${u.model}): invalid JSON output`, {
              provider: route.provider,
              model: u.model,
              attempt: attemptNo,
              scope: "model",
            });
          }
        }

        // Restore healthy status strictly on this model (and clear provider-wide cooldown without leaking latency to sibling models)
        providerHealth.recordSuccess(pmKey, route.provider, u.model, latencyMs, configFingerprint(u.secret, u.model));
        providerHealth.clearProviderCooldown(`${route.provider}:*`, route.provider, configFingerprint(u.secret));
        caches.availability.delete(route.provider);

        attempts.push({
          attempt: attemptNo,
          provider: route.provider,
          model: u.model,
          ok: true,
          latencyMs,
        });
        budget.addUsage(raw.usage);
        return {
          text: raw.text,
          json,
          provider: route.provider,
          model: u.model,
          truncated: raw.truncated,
          usage: raw.usage,
          attempts,
        };
      } catch (e) {
        const latencyMs = Date.now() - startedAt;
        let err: AwraError;
        if (isAwraError(e)) {
          err = e;
          err.opts.attempt = err.opts.attempt ?? attemptNo;
          err.opts.model = err.opts.model ?? u.model;
          err.opts.provider = err.opts.provider ?? route.provider;
        } else if (budget.signal.aborted || r.signal?.aborted) {
          err = new AwraError("CANCELLED", "Research cancelled", { provider: route.provider, model: u.model, attempt: attemptNo });
        } else if (timedOut) {
          err = new AwraError("TIMEOUT", `${route.provider} (${u.model}): request timed out after ${Math.round(timeoutMs / 1000)}s`, {
            provider: route.provider,
            model: u.model,
            attempt: attemptNo,
            scope: "provider",
          });
        } else {
          err = new AwraError("PROVIDER_UNAVAILABLE", `${route.provider} (${u.model}): network failure`, {
            provider: route.provider,
            model: u.model,
            attempt: attemptNo,
            scope: "provider",
          });
        }

        attempts.push({
          attempt: attemptNo,
          provider: route.provider,
          model: u.model,
          ok: false,
          code: err.code,
          status: err.opts.status,
          providerCode: err.opts.providerCode,
          invalidField: err.opts.invalidField,
          message: err.message,
          latencyMs,
        });
        last = err;

        if (err.code === "CANCELLED") throw err;

        // Update circuit breaker & provider health cache
        recordCircuitFailure(route, u.model, u.secret, err, latencyMs);

        // Provider-wide Gemini failures skip all remaining Gemini models immediately
        if (route.provider === "gemini" && err.opts.scope === "provider") {
          skipAllGemini = true;
        }

        // Diagnose structured-schema incompatibility: cache plain-JSON fallback for this model
        if (isSchemaParamError(err)) {
          caches.schemaCompat.set(pmKey, { plainJsonOnly: true });
          if (!plainJsonFallback && healthyNonGemini === 0 && budget.canUse("ai")) {
            budget.warnings.push(`${route.provider} (${u.model}) rejected structured schema parameter; retrying with compatible JSON-text mode`);
            continue; // try plainJsonFallback = true on same model when no external fallbacks exist
          }
        }

        budget.warnings.push(
          `AI attempt ${attemptNo} failed on ${route.provider} (${u.model}): ${err.code}${err.opts.status ? ` HTTP ${err.opts.status}` : ""}${err.opts.invalidField ? ` [field: ${err.opts.invalidField}]` : ""}; trying next eligible provider`,
        );
        break; // advance to next eligible route
      } finally {
        clearTimeout(timer);
        budget.signal.removeEventListener("abort", onAbort);
        r.signal?.removeEventListener("abort", onAbort);
      }
    }
  }

  if (last) {
    const finalCode: ErrorCode =
      last.code === "QUOTA_EXHAUSTED" ||
      last.code === "RATE_LIMITED" ||
      last.code === "INVALID_REQUEST" ||
      last.code === "REQUEST_TOO_LARGE" ||
      last.code === "INVALID_CREDENTIALS" ||
      last.code === "MODEL_OVERLOADED"
        ? last.code
        : "PROVIDER_UNAVAILABLE";
    const err = new AwraError(finalCode, `All eligible AI providers failed (${attempts.length} attempt(s)). Last: ${last.message}`, {
      ...last.opts,
    });
    (err as AwraError & { attempts?: AiAttempt[] }).attempts = attempts;
    throw err;
  }

  throw new AwraError("MISSING_API_KEY", `No eligible free-tier AI provider available. ${skipped.join("; ")}`);
}
