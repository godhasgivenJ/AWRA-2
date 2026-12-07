import type { AiRequestPurpose } from "../schema.ts";
import { Budget } from "./budget.ts";
import { caches, FRESH_HEALTH_TTL_MS, providerHealth, tokenWindow } from "./cache.ts";
import { configFingerprint, env, openrouterModelApproved, verifyGeminiModel, verifyGroqModel } from "./env.ts";
import { AwraError, isAwraError, sanitizeErrorText, type ErrorCode } from "./errors.ts";

export const GROQ_FREE_TPM_LIMIT = 8_000;
export const GROQ_SAFE_TPM_CEILING = 7_650;

export function estimatePromptTokens(system: string | undefined, user: string): number {
  return Math.ceil(((system?.length ?? 0) + user.length) / 3.4) + 140;
}

export type ProviderId = "gemini" | "groq" | "openrouter";

export type AiAttempt = {
  attempt: number;
  provider: ProviderId;
  model: string;
  respondingModel?: string;
  purpose?: AiRequestPurpose;
  ok: boolean;
  code?: string;
  status?: number;
  providerCode?: string;
  invalidField?: string;
  message?: string;
  latencyMs?: number;
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  estimatedInputTokens?: number;
  timestamp?: string;
};

export type AiRequest = {
  system?: string;
  user: string;
  /** Optional provider-aware prompt builder (e.g. compacts input for Groq's 8,000 TPM free-tier ceiling). */
  userForProvider?: (ctx: { provider: ProviderId; model: string; maxInputChars: number }) => string;
  purpose?: AiRequestPurpose;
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
  respondingModel?: string;
  truncated?: boolean;
  usage?: { input?: number; output?: number; total?: number };
  attempts: AiAttempt[];
};

type Fetch = typeof fetch;
type Raw = {
  text: string;
  respondingModel?: string;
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
};

const JSON_HINT = "\nRespond with a single valid JSON object only, with no markdown code fences or commentary.";

const COOLDOWN_MS = {
  MODEL_OVERLOAD: 3 * 60_000,      // 3-minute model overload cooldown
  MODEL_TIMEOUT: 90_000,           // 90-second model-scoped timeout cooldown (never disables sibling models)
  MODEL_ENVELOPE: 60_000,          // 60-second short cooldown for broken API envelope
  PROVIDER_OUTAGE: 3 * 60_000,     // 3-minute provider outage cooldown
  RATE_LIMIT_DEFAULT: 45_000,      // 45-second default when Retry-After header & body delay are absent
} as const;

/** Milliseconds until next daily quota reset (next midnight America/Los_Angeles for Gemini/Groq, bounded 1h..24h). */
function msUntilDailyReset(): number {
  const now = new Date();
  const utcMidnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 8, 0, 0); // 00:00 PST / 08:00 UTC
  const diff = utcMidnight - now.getTime();
  const wrapped = diff <= 0 ? diff + 24 * 3600_000 : diff;
  return Math.max(3600_000, Math.min(24 * 3600_000, wrapped));
}

function parseRetryAfter(h: string | null, bodyRetryDelay?: string, rawMessage?: string): number | undefined {
  if (h) {
    const s = Number(h);
    if (!Number.isNaN(s) && s > 0) return Math.min(Math.ceil(s * 1000), 3600_000);
    const d = Date.parse(h);
    if (!Number.isNaN(d)) return Math.min(Math.max(d - Date.now(), 1000), 3600_000);
  }
  if (bodyRetryDelay) {
    const m = /^(\d+(?:\.\d+)?)s$/i.exec(bodyRetryDelay.trim());
    if (m) return Math.min(Math.ceil(Number(m[1]) * 1000), 3600_000);
  }
  if (rawMessage) {
    // Parse Groq / OpenAI style "Please try again in 42.5s", "try again in 1m12.3s", "try again in 800ms"
    const mMinSec = /try again in\s+(\d+)m(\d+(?:\.\d+)?)s/i.exec(rawMessage);
    if (mMinSec) {
      const ms = (Number(mMinSec[1]) * 60 + Number(mMinSec[2])) * 1000;
      return Math.min(Math.max(Math.ceil(ms), 2_000), 3600_000);
    }
    const mSec = /try again in\s+(\d+(?:\.\d+)?)s\b/i.exec(rawMessage);
    if (mSec) {
      return Math.min(Math.max(Math.ceil(Number(mSec[1]) * 1000), 2_000), 3600_000);
    }
    const mMs = /try again in\s+(\d+(?:\.\d+)?)ms\b/i.exec(rawMessage);
    if (mMs) {
      return Math.min(Math.max(Math.ceil(Number(mMs[1])), 2_000), 3600_000);
    }
  }
  return undefined;
}

/** Extract sanitized upstream error code, message, invalid field, retry delay, and normalized text. */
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
    detailText = sanitizeErrorText(JSON.stringify(j), 700).toLowerCase();
  } catch {
    detailText = "";
  }

  return {
    providerCode: rawCode ? sanitizeErrorText(rawCode, 80) : undefined,
    message: rawMsg ? sanitizeErrorText(rawMsg, 220) : undefined,
    invalidField: invalidField ? sanitizeErrorText(invalidField, 100) : undefined,
    retryDelay,
    detailText,
  };
}

function isAbortLikeError(err: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  if (!err || typeof err !== "object") return false;
  const name = (err as { name?: string }).name ?? "";
  const msg = (err as { message?: string }).message ?? "";
  return name === "AbortError" || /aborted|abort/i.test(msg);
}

/**
 * Strips leading OpenRouter/proxy SSE keep-alive comment lines (e.g. `: OPENROUTER PROCESSING\n`)
 * and surrounding whitespace before parsing the HTTP API JSON envelope.
 */
function cleanApiEnvelopeText(raw: string): string {
  return raw
    .replace(/^\uFEFF/, "")
    .replace(/^(?:\s*:[^\n]*\r?\n)+/g, "")
    .trim();
}

async function readProviderJson(
  res: Response,
  provider: ProviderId,
  model: string,
  attempt: number,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  let rawText = "";
  try {
    rawText = await res.text();
  } catch (e) {
    // Re-throw aborts/timeouts untouched so they are NEVER mislabelled as malformed JSON!
    if (isAbortLikeError(e, signal)) throw e;
    throw new AwraError("PROVIDER_UNAVAILABLE", `${provider} (${model}): failed reading response stream`, {
      provider,
      model,
      status: res.status,
      attempt,
      scope: "model",
    });
  }

  const cleaned = cleanApiEnvelopeText(rawText);

  if (!res.ok) {
    let parsedBody: unknown = null;
    if (cleaned) {
      try {
        parsedBody = JSON.parse(cleaned);
      } catch {
        parsedBody = { message: cleaned.slice(0, 240) };
      }
    }
    const up = extractUpstreamError(parsedBody);
    const retryAfterMs = parseRetryAfter(res.headers.get("retry-after"), up.retryDelay, up.message);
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

    // 1. Credentials / permission errors -> provider-wide config_error
    if (res.status === 401 || res.status === 403 || /api_key_invalid|invalid_api_key|permission_denied|unauthenticated/.test(dt)) {
      throw new AwraError("INVALID_CREDENTIALS", `${provider} (${model}): credentials rejected${hint}`, { ...meta, scope: "provider" });
    }

    // 2. Single-request payload / TPM ceiling exceeded (e.g. Groq 413 or 400/429 "Request too large" or "Limit 8000, Requested 9200")
    const limitReqMatch = /limit\s+(\d+).*?requested\s+(\d+)/i.exec(dt);
    const singleRequestExceedsLimit =
      Boolean(limitReqMatch) && Number(limitReqMatch![2]) > Number(limitReqMatch![1]);
    if (
      res.status === 413 ||
      singleRequestExceedsLimit ||
      (/request too large|context_length_exceeded|maximum context length|prompt is too long|reduce your prompt|max_completion_tokens/.test(dt) &&
        (res.status === 400 || res.status === 429))
    ) {
      throw new AwraError("REQUEST_TOO_LARGE", `${provider} (${model}): request exceeded model token limit${hint}`, {
        ...meta,
        providerCode: up.providerCode || "REQUEST_TOO_LARGE",
        scope: "request",
      });
    }

    // 3. Model not found / unsupported / decommissioned -> model-specific disable
    if (
      res.status === 404 ||
      codeStr === "NOT_FOUND" ||
      /model_decommissioned|model_not_found|does not exist|not found for api version|not supported for generatecontent/.test(dt)
    ) {
      throw new AwraError("MODEL_UNAVAILABLE", `${provider} (${model}): model unavailable${hint}`, { ...meta, scope: "model" });
    }

    // 4. High demand / model overload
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

    // 5. Rate limits vs Daily/Billing Quota Exhaustion (402 / 429 / RESOURCE_EXHAUSTED)
    if (res.status === 402 || res.status === 429 || codeStr === "RESOURCE_EXHAUSTED") {
      const isPerMinuteRateLimit =
        /\b(tpm|rpm|tokens per minute|requests per minute|rate_limit_exceeded|rate limit reached)\b/.test(dt) &&
        !/\b(tpd|rpd|perday|per_day|tokens per day|requests per day|daily)\b/.test(dt);
      const isDaily =
        res.status === 402 ||
        (!isPerMinuteRateLimit &&
          /perday|per_day|requests_per_day|tokens_per_day|tokens per day|requests per day|\btpd\b|\brpd\b|daily|billing|credits|insufficient_quota|plan and billing/.test(dt));
      const isModelScopedQuota =
        provider !== "gemini" || /generaterequestsperdayperprojectpermodel|permodel/.test(dt.replace(/[^a-z]/g, ""));

      if (isDaily || (!isPerMinuteRateLimit && /quota|resource_exhausted/.test(dt) && !retryAfterMs)) {
        throw new AwraError("QUOTA_EXHAUSTED", `${provider} (${model}): quota exhausted${hint}`, {
          ...meta,
          providerCode: up.providerCode || "RESOURCE_EXHAUSTED",
          scope: isModelScopedQuota ? "model" : "provider",
          dailyQuota: isDaily,
        });
      }
      throw new AwraError("RATE_LIMITED", `${provider} (${model}): rate limited${hint}`, {
        ...meta,
        providerCode: up.providerCode || (isPerMinuteRateLimit ? "TPM_RATE_LIMITED" : "RATE_LIMITED"),
        scope: isModelScopedQuota ? "model" : "provider",
      });
    }

    // 6. Transient upstream server / timeout statuses
    if (res.status === 408 || res.status === 425 || res.status >= 500) {
      throw new AwraError("PROVIDER_UNAVAILABLE", `${provider} (${model}): temporarily unavailable (${res.status})${hint}`, {
        ...meta,
        scope: res.status === 408 ? "model" : "provider",
      });
    }

    // 7. Groq / OpenRouter JSON validation failure on structured output -> model/request incompatibility
    if (res.status === 400 && /json_validate_failed|failed to generate json/.test(dt)) {
      throw new AwraError("INVALID_REQUEST", `${provider} (${model}): structured JSON generation rejected${hint}`, {
        ...meta,
        invalidField: up.invalidField ?? "response_format",
        scope: "request",
      });
    }

    // 8. Other 4xx INVALID_REQUEST
    throw new AwraError("INVALID_REQUEST", `${provider} (${model}): request rejected (${res.status})${hint}`, {
      ...meta,
      scope: "request",
    });
  }

  // HTTP 2xx API envelope parsing (clearly distinguished from model-generated JSON content parsing!)
  if (!cleaned) {
    throw new AwraError("PROVIDER_UNAVAILABLE", `${provider} (${model}): empty HTTP ${res.status} response body from API`, {
      provider,
      model,
      status: res.status,
      providerCode: "EMPTY_API_ENVELOPE",
      attempt,
      scope: "model",
    });
  }
  try {
    const parsed = JSON.parse(cleaned) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") throw new Error("non-object envelope");
    // OpenRouter occasionally returns `{ error: { code, message } }` inside an HTTP 200 JSON body
    if (parsed.error && typeof parsed.error === "object" && !Array.isArray(parsed.choices) && !Array.isArray(parsed.candidates)) {
      const up = extractUpstreamError(parsed);
      const hint = up.message ? `: ${up.message}` : "";
      const isRate = /rate|429|limit|capacity/i.test(up.detailText);
      throw new AwraError(
        isRate ? "RATE_LIMITED" : "PROVIDER_UNAVAILABLE",
        `${provider} (${model}): upstream error in HTTP 200 payload${hint}`,
        {
          provider,
          model,
          status: res.status,
          providerCode: up.providerCode || "EMBEDDED_API_ERROR",
          retryAfterMs: parseRetryAfter(null, up.retryDelay, up.message),
          attempt,
          scope: "model",
        },
      );
    }
    return parsed;
  } catch (e) {
    if (isAwraError(e)) throw e;
    const preview = sanitizeErrorText(cleaned.slice(0, 80), 80);
    throw new AwraError("PROVIDER_UNAVAILABLE", `${provider} (${model}): malformed API JSON envelope (${preview || "unparseable"})`, {
      provider,
      model,
      status: res.status,
      providerCode: "MALFORMED_API_ENVELOPE",
      attempt,
      scope: "model",
    });
  }
}

/** Extracts visible text from OpenAI-compatible `message.content` (supports both string and content-part arrays). */
function extractChatMessageText(msg: unknown): string {
  if (!msg || typeof msg !== "object") return "";
  const rec = msg as Record<string, unknown>;
  if (typeof rec.content === "string") return rec.content;
  if (Array.isArray(rec.content)) {
    return rec.content
      .map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part === "object") {
          const p = part as Record<string, unknown>;
          if (p.type === "reasoning" || p.type === "thinking") return "";
          if (typeof p.text === "string") return p.text;
        }
        return "";
      })
      .join("");
  }
  return "";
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
  const body = await readProviderJson(res, "gemini", model, attempt, signal);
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
      "MALFORMED_JSON",
      `gemini (${model}): empty candidate response${blockReason ? ` (${blockReason})` : ""}`,
      { provider: "gemini", model, attempt, providerCode: "EMPTY_MODEL_CONTENT", scope: "request" },
    );
  }
  const u = body.usageMetadata as { promptTokenCount?: number; candidatesTokenCount?: number; totalTokenCount?: number } | undefined;
  const respondingModel = typeof body.modelVersion === "string" && body.modelVersion.trim() ? body.modelVersion.trim() : undefined;
  return {
    text,
    respondingModel,
    truncated: finishReason === "MAX_TOKENS",
    usage: u && { input: u.promptTokenCount, output: u.candidatesTokenCount, total: u.totalTokenCount },
  };
}

/**
 * Provider-specific adapter: Groq (`openai/gpt-oss-120b` with conservative 8,000 TPM free-tier awareness).
 * - Never sends Gemini-specific JSON schema fields or OpenRouter-specific parameters.
 * - Uses `max_completion_tokens` and `reasoning_effort: "low"` for reasoning models.
 */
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
  // Conservative token estimate (~3.4 chars/token + message framing overhead) + rolling 60s TPM window check
  const estInputTokens = estimatePromptTokens(r.system, userPrompt);
  const isFreeGptOss = env.freeTierOnly() && /gpt-oss-120b/i.test(model);
  const usedInWindow = isFreeGptOss ? tokenWindow.usedInWindow(`groq:${model}`) : 0;
  const remainingTpm = isFreeGptOss ? Math.max(0, GROQ_SAFE_TPM_CEILING - usedInWindow) : 12_000;
  const safeHeadroom = isFreeGptOss
    ? Math.max(32, Math.min(3400, remainingTpm - estInputTokens))
    : 6000;
  const requested = r.maxOutputTokens ?? 1500;
  const desired = isReasoning && requested > 64 ? Math.max(requested, 2200) : requested;
  const maxTokens = Math.max(16, Math.min(desired, safeHeadroom));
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
  const body = await readProviderJson(res, "groq", model, attempt, signal);
  const choice = Array.isArray(body.choices) ? (body.choices[0] as Record<string, unknown> | undefined) : undefined;
  const text = extractChatMessageText(choice?.message);
  if (!text.trim()) {
    const finish = typeof choice?.finish_reason === "string" ? choice.finish_reason : "";
    throw new AwraError(
      "MALFORMED_JSON",
      `groq (${model}): empty completion content${finish ? ` (finish_reason=${finish})` : ""}`,
      { provider: "groq", model, attempt, providerCode: "EMPTY_MODEL_CONTENT", scope: "request" },
    );
  }
  const u = body.usage as { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number } | undefined;
  const respondingModel = typeof body.model === "string" && body.model.trim() ? body.model.trim() : undefined;
  return {
    text,
    respondingModel,
    truncated: choice?.finish_reason === "length",
    usage: u && { input: u.prompt_tokens, output: u.completion_tokens, total: u.total_tokens },
  };
}

/** Provider-specific adapter: OpenRouter Free (`openrouter/free` zero-cost router, absolute last resort). */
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
  const body = await readProviderJson(res, "openrouter", model, attempt, signal);
  const choice = Array.isArray(body.choices) ? (body.choices[0] as Record<string, unknown> | undefined) : undefined;
  const text = extractChatMessageText(choice?.message);
  if (!text.trim()) {
    const finish = typeof choice?.finish_reason === "string" ? choice.finish_reason : "";
    throw new AwraError(
      "MALFORMED_JSON",
      `openrouter (${model}): empty completion content${finish ? ` (finish_reason=${finish})` : ""}`,
      { provider: "openrouter", model, attempt, providerCode: "EMPTY_MODEL_CONTENT", scope: "request" },
    );
  }
  const u = body.usage as { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number } | undefined;
  const respondingModel = typeof body.model === "string" && body.model.trim() ? body.model.trim() : undefined;
  return {
    text,
    respondingModel,
    truncated: choice?.finish_reason === "length",
    usage: u && { input: u.prompt_tokens, output: u.completion_tokens, total: u.total_tokens },
  };
}

/**
 * Strict free-tier routing priority:
 * 1. Gemini 3.8 Flash
 * 2. Gemini 3.8 Flash-Lite (only if confirmed)
 * 3. Gemini 3.5 Flash-Lite
 * 4. Groq — openai/gpt-oss-120b (ALWAYS before OpenRouter)
 * 5. OpenRouter — openrouter/free (absolute last resort)
 */
function buildRoutes(): CandidateRoute[] {
  return [
    {
      slotId: "gemini_primary",
      provider: "gemini",
      label: "Gemini 3.8 Flash",
      maxInputChars: 48_000,
      maxOutputCap: 16_384,
      usable: () => {
        const key = env.geminiKey();
        if (!key) return { ok: false, reason: "GEMINI_API_KEY not set" };
        const check = verifyGeminiModel(env.geminiModel());
        return check.ok ? { ok: true, model: check.model, secret: key } : check;
      },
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
    },
    {
      slotId: "groq",
      provider: "groq",
      label: "Groq GPT-OSS 120B",
      // Strict input budget (~3,300–3,600 tokens + ~1,200 system tokens = ~4,600 input tokens)
      // leaving 2,600–3,200 completion tokens safely inside Groq's 8,000 TPM free-tier ceiling.
      maxInputChars: 11_500,
      maxOutputCap: 3_400,
      usable: () => {
        const key = env.groqKey();
        if (!key) return { ok: false, reason: "GROQ_API_KEY not set" };
        const check = verifyGroqModel(env.groqModel());
        return check.ok ? { ok: true, model: check.model, secret: key } : check;
      },
    },
    {
      slotId: "openrouter",
      provider: "openrouter",
      label: "OpenRouter Free",
      maxInputChars: 24_000,
      maxOutputCap: 6_000,
      usable: () => {
        const key = env.openrouterKey();
        if (!key) return { ok: false, reason: "OPENROUTER_API_KEY not set" };
        const m = env.openrouterModel();
        if (!openrouterModelApproved(m)) return { ok: false, reason: "OPENROUTER_MODEL is not free-tier (FREE_TIER_ONLY)" };
        return { ok: true, model: m, secret: key };
      },
    },
  ];
}

/** Removes trailing commas before `}` or `]` outside quoted strings. */
function stripTrailingCommas(jsonText: string): string {
  let out = "";
  let inStr = false;
  let esc = false;
  for (let i = 0; i < jsonText.length; i++) {
    const ch = jsonText[i];
    if (inStr) {
      out += ch;
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      out += ch;
      continue;
    }
    if (ch === ",") {
      let j = i + 1;
      while (j < jsonText.length && /\s/.test(jsonText[j])) j++;
      if (jsonText[j] === "}" || jsonText[j] === "]") continue;
    }
    out += ch;
  }
  return out;
}

/** Extracts balanced top-level `{ ... }` candidates respecting JSON string literals and escapes. */
function extractBalancedJsonObjects(text: string): string[] {
  const candidates: string[] = [];
  let inStr = false;
  let esc = false;
  let depth = 0;
  let start = -1;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      continue;
    }
    if (ch === "{") {
      if (depth === 0) start = i;
      depth++;
    } else if (ch === "}") {
      if (depth > 0) {
        depth--;
        if (depth === 0 && start >= 0) {
          candidates.push(text.slice(start, i + 1));
          start = -1;
        }
      }
    }
  }
  return candidates;
}

/**
 * Deterministic structural salvage for truncated JSON objects (e.g. `finish_reason === "length"`):
 * trims the incomplete trailing fragment back to the last clean comma/value boundary and closes
 * open brackets/braces so already-completed valid sections can be preserved and later completed.
 * Never fabricates new fields, facts, or citations.
 */
function salvageTruncatedJsonObject(text: string): unknown | null {
  const start = text.indexOf("{");
  if (start < 0) return null;
  const slice = text.slice(start).trim();
  if (slice.length < 40) return null;

  const stack: string[] = [];
  let inStr = false;
  let esc = false;
  const safeCutPoints: number[] = [];

  for (let i = 0; i < slice.length; i++) {
    const ch = slice[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      continue;
    }
    if (ch === "{") stack.push("}");
    else if (ch === "[") stack.push("]");
    else if (ch === "}" || ch === "]") {
      if (stack.length && stack[stack.length - 1] === ch) stack.pop();
      safeCutPoints.push(i + 1);
    } else if (ch === ",") {
      safeCutPoints.push(i);
    }
  }

  // Try closing from the last few safe cut points backward (max 12 tries, strictly deterministic)
  for (let idx = safeCutPoints.length - 1; idx >= Math.max(0, safeCutPoints.length - 12); idx--) {
    const cut = slice.slice(0, safeCutPoints[idx]).replace(/,\s*$/, "");
    // Recompute remaining unclosed delimiters for this prefix
    const rem: string[] = [];
    let sIn = false;
    let sEsc = false;
    for (let j = 0; j < cut.length; j++) {
      const c = cut[j];
      if (sIn) {
        if (sEsc) sEsc = false;
        else if (c === "\\") sEsc = true;
        else if (c === '"') sIn = false;
        continue;
      }
      if (c === '"') sIn = true;
      else if (c === "{") rem.push("}");
      else if (c === "[") rem.push("]");
      else if ((c === "}" || c === "]") && rem.length && rem[rem.length - 1] === c) rem.pop();
    }
    if (sIn) continue;
    const closed = stripTrailingCommas(cut) + rem.reverse().join("");
    try {
      const parsed = JSON.parse(closed);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
    } catch {
      // try earlier boundary
    }
  }
  return null;
}

/**
 * Deterministic model-output JSON recovery pipeline:
 * 1. Strips `<think>` / `<reasoning>` tags.
 * 2. Extracts fenced ```json ... ``` blocks when present.
 * 3. Parses clean JSON directly.
 * 4. Extracts balanced `{ ... }` objects from surrounding prose (with safe trailing-comma cleanup).
 * 5. When `allowTruncatedSalvage` is true, salvages completed sections from truncated JSON (caller marks `truncated: true`).
 */
export function recoverJsonFromModelText(
  raw: string,
  opts: { allowTruncatedSalvage?: boolean } = {},
): { ok: true; value: unknown; salvagedTruncated: boolean } | { ok: false; reason: string } {
  const withoutThinking = raw
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/<reasoning>[\s\S]*?<\/reasoning>/gi, "")
    .trim();

  if (!withoutThinking) return { ok: false, reason: "empty model output after stripping reasoning tags" };

  // Collect candidate strings in priority order: fenced code blocks -> bare stripped text
  const fencedBlocks: string[] = [];
  const fenceRe = /```(?:json|JSON)?\s*\n?([\s\S]*?)```/g;
  let fm: RegExpExecArray | null;
  while ((fm = fenceRe.exec(withoutThinking)) !== null) {
    const inner = fm[1].trim();
    if (inner) fencedBlocks.push(inner);
  }

  const strippedBare = withoutThinking
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();

  const tryParseStrictOrClean = (s: string): unknown | undefined => {
    try {
      return JSON.parse(s);
    } catch {
      try {
        return JSON.parse(stripTrailingCommas(s));
      } catch {
        return undefined;
      }
    }
  };

  for (const candidate of [...fencedBlocks, strippedBare]) {
    const direct = tryParseStrictOrClean(candidate);
    if (direct !== undefined && typeof direct === "object" && direct !== null) {
      return { ok: true, value: direct, salvagedTruncated: false };
    }
    const balanced = extractBalancedJsonObjects(candidate).sort((a, b) => b.length - a.length);
    for (const objStr of balanced) {
      const parsed = tryParseStrictOrClean(objStr);
      if (parsed !== undefined && typeof parsed === "object" && parsed !== null) {
        return { ok: true, value: parsed, salvagedTruncated: false };
      }
    }
  }

  if (opts.allowTruncatedSalvage) {
    for (const candidate of [...fencedBlocks, strippedBare]) {
      const salvaged = salvageTruncatedJsonObject(candidate);
      if (salvaged !== null) {
        return { ok: true, value: salvaged, salvagedTruncated: true };
      }
    }
  }

  return { ok: false, reason: "no valid JSON object found in model output" };
}

export function parseJsonLoose(t: string): unknown {
  const rec = recoverJsonFromModelText(t, { allowTruncatedSalvage: false });
  if (rec.ok) return rec.value;
  throw new Error(rec.reason);
}

function recordCircuitFailure(route: CandidateRoute, model: string, secret: string, err: AwraError, latencyMs: number) {
  const providerKey = `${route.provider}:*`;
  const modelKey = `${route.provider}:${model}`;
  const credTag = configFingerprint(secret);
  const modelTag = configFingerprint(secret, model);
  const outcome = sanitizeErrorText(err.message, 180);

  // 1. Auth / Credentials failure -> provider-wide configuration error (disabled until config changes)
  if (err.code === "INVALID_CREDENTIALS") {
    providerHealth.recordFailure({
      key: providerKey,
      provider: route.provider,
      category: err.code,
      status: "config_error",
      disableUntilConfigChange: true,
      latencyMs,
      outcome,
      configTag: credTag,
    });
    caches.availability.set(route.provider, { reason: err.code }, 3600_000);
    return;
  }

  // 2. Invalid / decommissioned model -> disable strictly that model until configuration changes
  if (err.code === "MODEL_UNAVAILABLE") {
    providerHealth.recordFailure({
      key: modelKey,
      provider: route.provider,
      model,
      category: err.code,
      status: "disabled",
      disableUntilConfigChange: true,
      latencyMs,
      outcome,
      configTag: modelTag,
    });
    return;
  }

  // 3. Malformed model JSON -> output-format failure ONLY! Never put provider or model into cooldown!
  if (err.code === "MALFORMED_JSON") {
    providerHealth.recordFailure({
      key: modelKey,
      provider: route.provider,
      model,
      category: err.opts.providerCode ?? "MALFORMED_JSON",
      status: "invalid_response",
      latencyMs,
      outcome,
      configTag: modelTag,
    });
    return;
  }

  // 4. Oversized prompt / request parameter error -> request-construction issue, NOT a provider outage!
  if (err.code === "REQUEST_TOO_LARGE" || err.code === "INVALID_REQUEST") {
    providerHealth.recordFailure({
      key: modelKey,
      provider: route.provider,
      model,
      category: err.opts.providerCode ?? err.code,
      status: "degraded",
      latencyMs,
      outcome,
      configTag: modelTag,
    });
    return;
  }

  // 5. Model overload -> bounded model-scoped cooldown
  if (err.code === "MODEL_OVERLOADED") {
    const cd = err.opts.retryAfterMs ?? COOLDOWN_MS.MODEL_OVERLOAD;
    providerHealth.recordFailure({
      key: modelKey,
      provider: route.provider,
      model,
      category: "MODEL_OVERLOADED",
      status: "cooling_down",
      cooldownMs: cd,
      latencyMs,
      outcome,
      configTag: modelTag,
    });
    return;
  }

  // 6. Rate limit -> respect Retry-After, explicit `rate_limited` state (model-scoped unless provider-wide)
  if (err.code === "RATE_LIMITED") {
    const cd = err.opts.retryAfterMs ?? COOLDOWN_MS.RATE_LIMIT_DEFAULT;
    const isProviderScope = err.opts.scope === "provider";
    const key = isProviderScope ? providerKey : modelKey;
    providerHealth.recordFailure({
      key,
      provider: route.provider,
      model: isProviderScope ? undefined : model,
      category: err.opts.providerCode ?? "RATE_LIMITED",
      status: "rate_limited",
      cooldownMs: cd,
      latencyMs,
      outcome,
      configTag: isProviderScope ? credTag : modelTag,
    });
    if (isProviderScope) caches.availability.set(route.provider, { reason: err.code }, cd);
    return;
  }

  // 7. Daily / billing quota exhaustion -> cooldown until reset
  if (err.code === "QUOTA_EXHAUSTED") {
    const cd = err.opts.retryAfterMs ?? (err.opts.dailyQuota ? msUntilDailyReset() : COOLDOWN_MS.PROVIDER_OUTAGE);
    const isProviderScope = err.opts.scope === "provider";
    const key = isProviderScope ? providerKey : modelKey;
    providerHealth.recordFailure({
      key,
      provider: route.provider,
      model: isProviderScope ? undefined : model,
      category: "QUOTA_EXHAUSTED",
      status: "cooling_down",
      cooldownMs: cd,
      latencyMs,
      outcome,
      configTag: isProviderScope ? credTag : modelTag,
    });
    if (isProviderScope) caches.availability.set(route.provider, { reason: err.code }, cd);
    return;
  }

  // 8. Timeout -> strictly model-scoped bounded cooldown (90s) so sibling models (e.g. Gemini 3.5 Flash-Lite) & Groq remain eligible!
  if (err.code === "TIMEOUT") {
    const cd = err.opts.retryAfterMs ?? COOLDOWN_MS.MODEL_TIMEOUT;
    providerHealth.recordFailure({
      key: modelKey,
      provider: route.provider,
      model,
      category: "TIMEOUT",
      status: "cooling_down",
      cooldownMs: cd,
      latencyMs,
      outcome,
      configTag: modelTag,
    });
    return;
  }

  // 9. Provider unavailable / network / broken API envelope
  if (err.code === "PROVIDER_UNAVAILABLE") {
    const isEnvelope = err.opts.providerCode === "MALFORMED_API_ENVELOPE" || err.opts.providerCode === "EMPTY_API_ENVELOPE";
    const isProviderWide = err.opts.scope === "provider" && !isEnvelope;
    const cd = err.opts.retryAfterMs ?? (isEnvelope ? COOLDOWN_MS.MODEL_ENVELOPE : isProviderWide ? COOLDOWN_MS.PROVIDER_OUTAGE : COOLDOWN_MS.MODEL_OVERLOAD);
    const key = isProviderWide ? providerKey : modelKey;
    providerHealth.recordFailure({
      key,
      provider: route.provider,
      model: isProviderWide ? undefined : model,
      category: err.opts.providerCode ?? err.code,
      status: isEnvelope ? "invalid_response" : "cooling_down",
      cooldownMs: cd,
      latencyMs,
      outcome,
      configTag: isProviderWide ? credTag : modelTag,
    });
    if (isProviderWide) caches.availability.set(route.provider, { reason: err.code }, cd);
  }
}

function isSchemaParamError(err: AwraError): boolean {
  if (err.code !== "INVALID_REQUEST") return false;
  const hay = `${err.message} ${err.opts.invalidField ?? ""}`.toLowerCase();
  return /responsejsonschema|response_json_schema|responseschema|response_schema|response_format|json_validate_failed|schema|reasoning_effort/.test(hay);
}

/**
 * Traffic-aware sequential AI execution across verified free-tier models.
 * Priority: Gemini 3.8 Flash -> Gemini 3.8 Flash-Lite (only if confirmed) -> Gemini 3.5 Flash-Lite -> Groq GPT-OSS 120B -> OpenRouter Free.
 * - Never makes probe calls or parallel provider calls.
 * - Groq ALWAYS takes priority over OpenRouter; OpenRouter is never invoked while Groq is eligible & unattempted.
 * - Every network attempt calls `budget.consume("ai")` first.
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

  const isRouteHealthyNow = (rt: CandidateRoute): boolean => {
    if (opts.providers && !opts.providers.includes(rt.provider)) return false;
    const u = rt.usable();
    if (!u.ok) return false;
    const legacyCd = caches.availability.get(rt.provider);
    if (legacyCd && providerHealth.isBlocked(`${rt.provider}:*`, configFingerprint(u.secret)).blocked) return false;
    if (providerHealth.isBlocked(`${rt.provider}:*`, configFingerprint(u.secret)).blocked) return false;
    if (providerHealth.isBlocked(`${rt.provider}:${u.model}`, configFingerprint(u.secret, u.model)).blocked) return false;
    return true;
  };

  const healthyNonGemini = routes.filter((rt) => rt.provider !== "gemini" && isRouteHealthyNow(rt)).length;

  for (const route of routes) {
    if (attempts.length > 0 && !budget.canUse("ai")) break;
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

    // Check circuit-breaker health cache (strictly per-model + provider-wide)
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

    // Reserve at least 1 attempt for healthy Groq/OpenRouter when Gemini has already spent or failed an attempt in this job
    const remainingBudget = budget.limits.ai - budget.used.ai;
    const priorGeminiFailures = budget.providerFailuresUsed.gemini ?? 0;
    if (
      route.provider === "gemini" &&
      (geminiAttemptsUsed >= 1 || priorGeminiFailures >= 1) &&
      healthyNonGemini > 0 &&
      remainingBudget <= 1
    ) {
      skipped.push(`${route.label} (${u.model}): skipped to preserve remaining budget for Groq/OpenRouter fallback`);
      continue;
    }

    triedProviderModels.add(pmKey);

    let activeMaxInputChars = route.maxInputChars;
    let plainJsonFallback = false;

    // At most 2 attempts on the same model:
    // - 1st attempt: normal mode
    // - 2nd attempt ONLY when:
    //   (a) REQUEST_TOO_LARGE occurred -> retry with stricter compacted input (without cooling down provider), OR
    //   (b) schema param rejected AND no other healthy fallback providers remain -> retry plain JSON mode.
    for (let localTry = 0; localTry < 2; localTry++) {
      if (localTry > 0 && !budget.canUse("ai")) break;

      let userPrompt = r.userForProvider
        ? r.userForProvider({ provider: route.provider, model: u.model, maxInputChars: activeMaxInputChars })
        : r.user;

      // Token-aware pre-flight guard for Groq's free-tier 8,000 TPM ceiling:
      // Prevent predictable oversized single requests AND cumulative back-to-back TPM window overruns BEFORE sending!
      const isFreeGroqTpm = route.provider === "groq" && env.freeTierOnly() && /gpt-oss-120b/i.test(u.model);
      if (isFreeGroqTpm) {
        let estIn = estimatePromptTokens(r.system, userPrompt);
        const minUsefulOut = r.json ? 950 : Math.min(r.maxOutputTokens ?? 32, 64);
        const usedInMin = tokenWindow.usedInWindow(pmKey);

        // 1. If the single prompt leaves insufficient output headroom, proactively tighten compaction before firing!
        const availableSingle = Math.max(0, GROQ_SAFE_TPM_CEILING - usedInMin - minUsefulOut);
        if (r.userForProvider && estIn > availableSingle && availableSingle >= 1_200) {
          const tighterChars = Math.max(4_200, Math.floor((availableSingle - Math.ceil((r.system?.length ?? 0) / 3.4) - 180) * 3.2));
          if (tighterChars < activeMaxInputChars) {
            activeMaxInputChars = tighterChars;
            userPrompt = r.userForProvider({ provider: route.provider, model: u.model, maxInputChars: activeMaxInputChars });
            estIn = estimatePromptTokens(r.system, userPrompt);
          }
        }

        // 2. If cumulative rolling-minute usage + this request still exceeds Groq's 8,000 TPM ceiling,
        //    skip firing a doomed 429 request and immediately advance to next eligible provider (or report cooldown)!
        const projectedTotal = usedInMin + estIn + minUsefulOut;
        if (projectedTotal > GROQ_SAFE_TPM_CEILING) {
          const waitMs =
            usedInMin > 0
              ? tokenWindow.msUntilCapacity(pmKey, GROQ_SAFE_TPM_CEILING, estIn + minUsefulOut)
              : 0;
          const reasonMsg =
            usedInMin > 0
              ? `groq (${u.model}): predicted TPM window overrun (${usedInMin} used + ~${estIn + minUsefulOut} needed > ${GROQ_FREE_TPM_LIMIT} TPM)`
              : `groq (${u.model}): single request (~${estIn + minUsefulOut} tokens) exceeds ${GROQ_FREE_TPM_LIMIT} TPM allowance`;
          const preErr = new AwraError(usedInMin > 0 ? "RATE_LIMITED" : "REQUEST_TOO_LARGE", reasonMsg, {
            provider: "groq",
            model: u.model,
            providerCode: usedInMin > 0 ? "TPM_WINDOW_PRECHECK" : "REQUEST_TOO_LARGE_PRECHECK",
            retryAfterMs: waitMs > 0 ? waitMs : undefined,
            scope: usedInMin > 0 ? "model" : "request",
          });
          last = preErr;
          if (waitMs > 0) {
            providerHealth.recordFailure({
              key: pmKey,
              provider: "groq",
              model: u.model,
              category: "TPM_WINDOW_PRECHECK",
              status: "rate_limited",
              cooldownMs: waitMs,
              outcome: reasonMsg,
              configTag: configFingerprint(u.secret, u.model),
            });
          }
          budget.warnings.push(`${reasonMsg}; skipped doomed request and trying next eligible provider`);
          break;
        }
      }

      budget.consume("ai"); // throws BUDGET_EXHAUSTED before exceeding limit
      if (route.provider === "gemini") geminiAttemptsUsed++;
      const attemptNo = budget.used.ai;
      budget.addEstimatedTokens((r.system?.length ?? 0) + userPrompt.length);

      const ctl = new AbortController();
      const onAbort = () => ctl.abort();
      budget.signal.addEventListener("abort", onAbort);
      r.signal?.addEventListener("abort", onAbort);
      let timedOut = false;

      const modelBaseTimeout =
        route.provider === "groq"
          ? 28_000
          : route.provider === "openrouter"
            ? 38_000
            : Math.min(48_000, 26_000 + Math.round(((r.maxOutputTokens ?? 4000) / 1000) * 1_600));
      const requestedTimeout = r.timeoutMs ? Math.min(r.timeoutMs, modelBaseTimeout) : modelBaseTimeout;
      const remJob = budget.remainingJobMs();
      const hasFallbackLeft =
        route.provider !== "openrouter" &&
        budget.limits.ai - budget.used.ai >= 1 &&
        routes.some((other) => other.slotId !== route.slotId && !triedProviderModels.has(`${other.provider}:${other.usable().ok ? (other.usable() as { ok: true; model: string }).model : ""}`) && isRouteHealthyNow(other));
      const jobCap = Number.isFinite(remJob)
        ? Math.max(8_000, hasFallbackLeft ? Math.floor((remJob - 3_000) * 0.58) : remJob - 2_500)
        : requestedTimeout;
      const timeoutMs = Math.max(6_000, Math.min(requestedTimeout, jobCap));
      const timer = setTimeout(() => {
        timedOut = true;
        ctl.abort();
      }, timeoutMs);
      const startedAt = Date.now();
      providerHealth.markProcessing(pmKey, route.provider, u.model, configFingerprint(u.secret, u.model));

      try {
        const raw =
          route.provider === "gemini"
            ? await callGemini(u.model, r, userPrompt, plainJsonFallback, ctl.signal, f, attemptNo)
            : route.provider === "groq"
              ? await callGroq(u.model, r, userPrompt, plainJsonFallback, ctl.signal, f, attemptNo)
              : await callOpenRouter(u.model, r, userPrompt, plainJsonFallback, ctl.signal, f, attemptNo);
        const latencyMs = Date.now() - startedAt;

        let json: unknown;
        let salvagedTruncated = false;
        if (r.json) {
          const recovered = recoverJsonFromModelText(raw.text, { allowTruncatedSalvage: Boolean(raw.truncated) });
          if (!recovered.ok) {
            throw new AwraError("MALFORMED_JSON", `${route.provider} (${u.model}): malformed model JSON (${recovered.reason})`, {
              provider: route.provider,
              model: u.model,
              providerCode: "MALFORMED_MODEL_JSON",
              attempt: attemptNo,
              scope: "request",
            });
          }
          json = recovered.value;
          salvagedTruncated = recovered.salvagedTruncated;
        }

        // Restore healthy status strictly on this model (and clear provider-wide cooldown without leaking latency to sibling models)
        providerHealth.recordSuccess(pmKey, route.provider, u.model, latencyMs, configFingerprint(u.secret, u.model));
        providerHealth.clearProviderCooldown(`${route.provider}:*`, route.provider, configFingerprint(u.secret));
        caches.availability.delete(route.provider);
        const estInForAttempt = Math.ceil(((r.system?.length ?? 0) + userPrompt.length) / 4);
        const recordedTokens =
          raw.usage?.total ??
          (raw.usage?.input ?? estimatePromptTokens(r.system, userPrompt)) +
            (raw.usage?.output ?? Math.ceil(raw.text.length / 3.5));
        tokenWindow.recordUsage(pmKey, recordedTokens);

        attempts.push({
          attempt: attemptNo,
          provider: route.provider,
          model: u.model,
          ...(raw.respondingModel ? { respondingModel: raw.respondingModel } : {}),
          purpose: r.purpose ?? "report_synthesis",
          ok: true,
          latencyMs,
          ...(typeof raw.usage?.input === "number" ? { inputTokens: raw.usage.input } : {}),
          ...(typeof raw.usage?.output === "number" ? { outputTokens: raw.usage.output } : {}),
          ...(typeof raw.usage?.total === "number" ? { totalTokens: raw.usage.total } : {}),
          estimatedInputTokens: estInForAttempt,
          timestamp: new Date().toISOString(),
        });
        budget.addUsage(raw.usage);
        return {
          text: raw.text,
          json,
          provider: route.provider,
          model: u.model,
          respondingModel: raw.respondingModel,
          truncated: Boolean(raw.truncated || salvagedTruncated),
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
            scope: "model",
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
          purpose: r.purpose ?? "report_synthesis",
          ok: false,
          code: err.code,
          status: err.opts.status,
          providerCode: err.opts.providerCode,
          invalidField: err.opts.invalidField,
          message: err.message,
          latencyMs,
          estimatedInputTokens: Math.ceil(((r.system?.length ?? 0) + userPrompt.length) / 4),
          timestamp: new Date().toISOString(),
        });
        last = err;

        if (err.code === "CANCELLED") throw err;

        // Update circuit breaker & provider health cache (calibrated per failure category)
        recordCircuitFailure(route, u.model, u.secret, err, latencyMs);
        budget.recordProviderFailure(route.provider);

        // Provider-wide Gemini failures (e.g. invalid API key or provider outage) skip remaining Gemini models immediately
        if (route.provider === "gemini" && err.opts.scope === "provider") {
          skipAllGemini = true;
        }

        // Oversized prompt recovery: tighten prompt compaction on the SAME provider if budget permits
        if (err.code === "REQUEST_TOO_LARGE" && localTry === 0 && r.userForProvider && budget.canUse("ai")) {
          activeMaxInputChars = Math.max(5_200, Math.floor(activeMaxInputChars * 0.6));
          budget.warnings.push(`${route.provider} (${u.model}) rejected oversized prompt; retrying with tighter evidence compaction`);
          continue;
        }

        // Structured-schema incompatibility: cache plain-JSON fallback for this model
        if (isSchemaParamError(err)) {
          caches.schemaCompat.set(pmKey, { plainJsonOnly: true });
          if (localTry === 0 && r.json && !plainJsonFallback && healthyNonGemini === 0 && budget.canUse("ai")) {
            plainJsonFallback = true;
            budget.warnings.push(`${route.provider} (${u.model}) rejected structured schema parameter; retrying with compatible JSON-text mode`);
            continue;
          }
        }

        // Single malformed model JSON on Groq/Gemini when Groq is preferred or no healthier fallback remains:
        // try plainJsonFallback once ONLY if no other eligible fallback exists; otherwise advance cleanly to next provider
        if (err.code === "MALFORMED_JSON" && localTry === 0 && r.json && !plainJsonFallback && !hasFallbackLeft && budget.canUse("ai")) {
          plainJsonFallback = true;
          budget.warnings.push(`${route.provider} (${u.model}) returned malformed JSON; retrying with stricter JSON format`);
          continue;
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
      last.code === "MODEL_OVERLOADED" ||
      last.code === "MALFORMED_JSON" ||
      last.code === "TIMEOUT"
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

// ============================================================================
// Pre-Research & Pre-Synthesis Fail-Fast Availability Gate (AWRA V3.2.6)
// ============================================================================

export type AvailabilityRouteInfo = {
  slotId: string;
  provider: ProviderId;
  label: string;
  model: string;
  freshHealthy: boolean;
  usedTokensInMinute: number;
};

export type AvailabilitySnapshot = {
  hasConfigured: boolean;
  eligibleRoutes: AvailabilityRouteInfo[];
  freshHealthyRoute?: AvailabilityRouteInfo;
  blockedReasons: string[];
  soonestRetryAfterSeconds?: number;
  primaryBlockingCode: ErrorCode;
};

/**
 * Step 1 & Step 2 (ZERO external API calls): inspects configured providers, model eligibility,
 * recent healthy timestamps, active cooldowns, rate-limit reset times, and rolling TPM allowances
 * in strict routing priority order (Gemini -> Groq -> OpenRouter).
 */
export function evaluateProviderAvailability(opts: { providers?: string[]; freshTtlMs?: number; minGroqTokens?: number } = {}): AvailabilitySnapshot {
  const routes = buildRoutes();
  const freshTtl = opts.freshTtlMs ?? FRESH_HEALTH_TTL_MS;
  const minGroqNeeded = opts.minGroqTokens ?? 1_500;
  const now = Date.now();

  let hasConfigured = false;
  const eligibleRoutes: AvailabilityRouteInfo[] = [];
  const blockedReasons: string[] = [];
  let soonestRetryMs: number | undefined;
  const blockCodes: ErrorCode[] = [];

  for (const route of routes) {
    if (opts.providers && !opts.providers.includes(route.provider)) continue;
    const u = route.usable();
    if (!u.ok) {
      blockedReasons.push(`${route.label}: ${u.reason}`);
      continue;
    }
    hasConfigured = true;
    const pmKey = `${route.provider}:${u.model}`;
    const credTag = configFingerprint(u.secret);
    const modelTag = configFingerprint(u.secret, u.model);

    const provBlock = providerHealth.isBlocked(`${route.provider}:*`, credTag);
    if (provBlock.blocked) {
      const sec = provBlock.retryAfterMs ? Math.ceil(provBlock.retryAfterMs / 1000) : undefined;
      if (provBlock.retryAfterMs && (!soonestRetryMs || provBlock.retryAfterMs < soonestRetryMs)) {
        soonestRetryMs = provBlock.retryAfterMs;
      }
      blockedReasons.push(`${route.label} (${u.model}): ${provBlock.reason}${sec ? ` (${sec}s cooldown)` : ""}`);
      blockCodes.push(
        provBlock.reason === "INVALID_CREDENTIALS"
          ? "INVALID_CREDENTIALS"
          : provBlock.reason === "RATE_LIMITED"
            ? "RATE_LIMITED"
            : provBlock.reason === "QUOTA_EXHAUSTED"
              ? "QUOTA_EXHAUSTED"
              : "PROVIDER_UNAVAILABLE",
      );
      continue;
    }

    const modelBlock = providerHealth.isBlocked(pmKey, modelTag);
    if (modelBlock.blocked) {
      const sec = modelBlock.retryAfterMs ? Math.ceil(modelBlock.retryAfterMs / 1000) : undefined;
      if (modelBlock.retryAfterMs && (!soonestRetryMs || modelBlock.retryAfterMs < soonestRetryMs)) {
        soonestRetryMs = modelBlock.retryAfterMs;
      }
      blockedReasons.push(`${route.label} (${u.model}): ${modelBlock.reason}${sec ? ` (${sec}s cooldown)` : ""}`);
      blockCodes.push(
        modelBlock.reason === "MODEL_UNAVAILABLE"
          ? "MODEL_UNAVAILABLE"
          : modelBlock.reason === "MODEL_OVERLOADED"
            ? "MODEL_OVERLOADED"
            : modelBlock.reason === "RATE_LIMITED" || modelBlock.reason === "TPM_WINDOW_PRECHECK"
              ? "RATE_LIMITED"
              : modelBlock.reason === "QUOTA_EXHAUSTED"
                ? "QUOTA_EXHAUSTED"
                : modelBlock.reason === "TIMEOUT"
                  ? "TIMEOUT"
                  : "PROVIDER_UNAVAILABLE",
      );
      continue;
    }

    // Check rolling 60s TPM window for Groq free-tier so saturated TPM is surfaced cleanly
    const usedTokensInMinute = tokenWindow.usedInWindow(pmKey, 60_000, now);
    if (route.provider === "groq" && env.freeTierOnly() && /gpt-oss-120b/i.test(u.model)) {
      if (usedTokensInMinute + minGroqNeeded > GROQ_SAFE_TPM_CEILING) {
        const waitMs = tokenWindow.msUntilCapacity(pmKey, GROQ_SAFE_TPM_CEILING, minGroqNeeded, 60_000, now);
        const sec = Math.ceil(waitMs / 1000);
        if (!soonestRetryMs || waitMs < soonestRetryMs) soonestRetryMs = waitMs;
        blockedReasons.push(`${route.label} (${u.model}): TPM window saturated (${usedTokensInMinute}/${GROQ_FREE_TPM_LIMIT} tokens used, ~${sec}s remaining)`);
        blockCodes.push("RATE_LIMITED");
        continue;
      }
    }

    // Determine whether we have a fresh recent real success (Vercel cold starts have no record -> unknown/stale, NOT fresh!)
    const rec = providerHealth.get(pmKey, modelTag);
    const lastSuccessMs = rec?.lastSuccessAt ? Date.parse(rec.lastSuccessAt) : NaN;
    const lastFailureMs = rec?.lastFailureAt ? Date.parse(rec.lastFailureAt) : NaN;
    const freshHealthy =
      Number.isFinite(lastSuccessMs) &&
      now - lastSuccessMs <= freshTtl &&
      (!Number.isFinite(lastFailureMs) || lastSuccessMs >= lastFailureMs) &&
      rec?.status === "healthy";

    eligibleRoutes.push({
      slotId: route.slotId,
      provider: route.provider,
      label: route.label,
      model: u.model,
      freshHealthy,
      usedTokensInMinute,
    });
  }

  const freshHealthyRoute = eligibleRoutes.find((r) => r.freshHealthy);
  const primaryBlockingCode: ErrorCode = !hasConfigured
    ? "MISSING_API_KEY"
    : blockCodes.includes("RATE_LIMITED")
      ? "RATE_LIMITED"
      : blockCodes.includes("QUOTA_EXHAUSTED")
        ? "QUOTA_EXHAUSTED"
        : blockCodes.includes("MODEL_OVERLOADED")
          ? "MODEL_OVERLOADED"
          : blockCodes.includes("INVALID_CREDENTIALS")
            ? "INVALID_CREDENTIALS"
            : blockCodes.includes("TIMEOUT")
              ? "TIMEOUT"
              : "PROVIDER_UNAVAILABLE";

  return {
    hasConfigured,
    eligibleRoutes,
    freshHealthyRoute,
    blockedReasons,
    soonestRetryAfterSeconds: soonestRetryMs ? Math.max(1, Math.ceil(soonestRetryMs / 1000)) : undefined,
    primaryBlockingCode,
  };
}

export type AvailabilityGateResult = {
  available: boolean;
  verifiedBy: "recent_health" | "minimal_probe" | "eligible_unprobed" | "blocked";
  provider?: ProviderId;
  model?: string;
  probesMade: number;
  attempts: AiAttempt[];
  code?: ErrorCode;
  message?: string;
  retryAfterSeconds?: number;
  details: string[];
};

const inFlightProbeByKey = new Map<string, Promise<AvailabilityGateResult>>();

/**
 * Pre-research fail-fast availability gate:
 * 1. Zero-cost local inspection of config, cooldowns, rate limits, and TPM allowance.
 * 2. Reuses fresh recent healthy provider status with ZERO external probes.
 * 3. When status is unknown/stale and `allowProbe` is true, sends a minimal generation request
 *    (strictly following Gemini -> Groq -> OpenRouter priority) stopping at the FIRST working provider.
 *    Every actual probe is counted against `budget.consume("ai")` and `budget.recordAvailabilityCheck()`.
 *    Deduplicates concurrent identical checks via single-flight promise tracking.
 */
export async function ensureAiAvailability(
  budget: Budget,
  opts: {
    fetchImpl?: Fetch;
    providers?: string[];
    allowProbe?: boolean;
    maxProbes?: number;
    freshTtlMs?: number;
    dedupKey?: string;
  } = {},
): Promise<AvailabilityGateResult> {
  const runCheck = async (): Promise<AvailabilityGateResult> => {
    const snap = evaluateProviderAvailability({ providers: opts.providers, freshTtlMs: opts.freshTtlMs });

    // Step 1a: No configured free-tier AI credentials -> fail immediately before any external research
    if (!snap.hasConfigured) {
      return {
        available: false,
        verifiedBy: "blocked",
        probesMade: 0,
        attempts: [],
        code: "MISSING_API_KEY",
        message: "No approved free-tier AI provider is configured (GEMINI_API_KEY, GROQ_API_KEY, or OPENROUTER_API_KEY).",
        details: snap.blockedReasons,
      };
    }

    // Step 1b: All configured providers are currently cooling down / rate limited / disabled -> fail fast with 0 requests
    if (snap.eligibleRoutes.length === 0) {
      return {
        available: false,
        verifiedBy: "blocked",
        probesMade: 0,
        attempts: [],
        code: snap.primaryBlockingCode,
        message: "AI providers are currently unavailable.",
        retryAfterSeconds: snap.soonestRetryAfterSeconds,
        details: snap.blockedReasons,
      };
    }

    // Step 1c: Remaining AI budget exhausted before even starting
    if (!budget.canUse("ai")) {
      return {
        available: false,
        verifiedBy: "blocked",
        probesMade: 0,
        attempts: [],
        code: "BUDGET_EXHAUSTED",
        message: "Insufficient remaining AI request budget for this research job.",
        details: snap.blockedReasons,
      };
    }

    // Step 2: Reuse recent healthy provider status with ZERO probe requests
    if (snap.freshHealthyRoute) {
      return {
        available: true,
        verifiedBy: "recent_health",
        provider: snap.freshHealthyRoute.provider,
        model: snap.freshHealthyRoute.model,
        probesMade: 0,
        attempts: [],
        details: snap.blockedReasons,
      };
    }

    // Step 3: Availability is unknown/stale (e.g., cold start or >5m old).
    // If probing is disabled for this call, allow proceeding with the highest-priority eligible route.
    if (opts.allowProbe === false) {
      return {
        available: true,
        verifiedBy: "eligible_unprobed",
        provider: snap.eligibleRoutes[0].provider,
        model: snap.eligibleRoutes[0].model,
        probesMade: 0,
        attempts: [],
        details: snap.blockedReasons,
      };
    }

    // Minimal bounded availability probe: keep at least 1 AI attempt reserved for synthesis when budget >= 2
    const remainingAi = budget.limits.ai - budget.used.ai;
    const maxProbes = opts.maxProbes ?? Math.min(snap.eligibleRoutes.length, Math.max(1, remainingAi - 1));
    const f = opts.fetchImpl ?? fetch;
    const routes = buildRoutes();
    const probeAttempts: AiAttempt[] = [];
    const details = [...snap.blockedReasons];
    let probesMade = 0;
    let skipAllGemini = false;
    let lastCode: ErrorCode = "PROVIDER_UNAVAILABLE";

    for (const candidate of snap.eligibleRoutes) {
      if (probesMade >= maxProbes || !budget.canUse("ai")) break;
      if (candidate.provider === "gemini" && skipAllGemini) continue;

      const route = routes.find((r) => r.slotId === candidate.slotId);
      if (!route) continue;
      const u = route.usable();
      if (!u.ok) continue;

      const pmKey = `${route.provider}:${u.model}`;
      if (providerHealth.isBlocked(`${route.provider}:*`, configFingerprint(u.secret)).blocked) continue;
      if (providerHealth.isBlocked(pmKey, configFingerprint(u.secret, u.model)).blocked) continue;

      budget.consume("ai");
      budget.recordAvailabilityCheck();
      probesMade++;
      const attemptNo = budget.used.ai;
      const probeReq: AiRequest = {
        user: "Reply OK.",
        maxOutputTokens: 16,
        json: false,
        timeoutMs: 8_000,
      };
      budget.addEstimatedTokens(probeReq.user.length);

      const ctl = new AbortController();
      const onAbort = () => ctl.abort();
      budget.signal.addEventListener("abort", onAbort);
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        ctl.abort();
      }, 8_000);
      const startedAt = Date.now();
      providerHealth.markProcessing(pmKey, route.provider, u.model, configFingerprint(u.secret, u.model));

      try {
        const raw =
          route.provider === "gemini"
            ? await callGemini(u.model, probeReq, probeReq.user, true, ctl.signal, f, attemptNo)
            : route.provider === "groq"
              ? await callGroq(u.model, probeReq, probeReq.user, true, ctl.signal, f, attemptNo)
              : await callOpenRouter(u.model, probeReq, probeReq.user, true, ctl.signal, f, attemptNo);
        const latencyMs = Date.now() - startedAt;

        providerHealth.recordSuccess(pmKey, route.provider, u.model, latencyMs, configFingerprint(u.secret, u.model));
        providerHealth.clearProviderCooldown(`${route.provider}:*`, route.provider, configFingerprint(u.secret));
        caches.availability.delete(route.provider);
        tokenWindow.recordUsage(pmKey, raw.usage?.total ?? 24);
        budget.addUsage(raw.usage);

        probeAttempts.push({
          attempt: attemptNo,
          provider: route.provider,
          model: u.model,
          ...(raw.respondingModel ? { respondingModel: raw.respondingModel } : {}),
          purpose: "availability_check",
          ok: true,
          latencyMs,
          ...(typeof raw.usage?.input === "number" ? { inputTokens: raw.usage.input } : {}),
          ...(typeof raw.usage?.output === "number" ? { outputTokens: raw.usage.output } : {}),
          ...(typeof raw.usage?.total === "number" ? { totalTokens: raw.usage.total } : {}),
          estimatedInputTokens: Math.ceil(probeReq.user.length / 4),
          timestamp: new Date().toISOString(),
        });
        // Stop probing immediately once a single usable provider is confirmed!
        return {
          available: true,
          verifiedBy: "minimal_probe",
          provider: route.provider,
          model: u.model,
          probesMade,
          attempts: probeAttempts,
          details,
        };
      } catch (e) {
        const latencyMs = Date.now() - startedAt;
        const err: AwraError = isAwraError(e)
          ? e
          : budget.signal.aborted
            ? new AwraError("CANCELLED", "Research cancelled", { provider: route.provider, model: u.model, attempt: attemptNo })
            : timedOut
              ? new AwraError("TIMEOUT", `${route.provider} (${u.model}): availability check timed out after 8s`, {
                  provider: route.provider,
                  model: u.model,
                  attempt: attemptNo,
                  scope: "model",
                })
              : new AwraError("PROVIDER_UNAVAILABLE", `${route.provider} (${u.model}): availability check network error`, {
                  provider: route.provider,
                  model: u.model,
                  attempt: attemptNo,
                  scope: "provider",
                });
        if (err.code === "CANCELLED") throw err;

        lastCode = err.code;
        recordCircuitFailure(route, u.model, u.secret, err, latencyMs);
        budget.recordProviderFailure(route.provider);
        if (route.provider === "gemini" && err.opts.scope === "provider") skipAllGemini = true;

        probeAttempts.push({
          attempt: attemptNo,
          provider: route.provider,
          model: u.model,
          purpose: "availability_check",
          ok: false,
          code: err.code,
          status: err.opts.status,
          providerCode: err.opts.providerCode,
          message: err.message,
          latencyMs,
          estimatedInputTokens: Math.ceil(probeReq.user.length / 4),
          timestamp: new Date().toISOString(),
        });
        details.push(`${route.label} (${u.model}): ${err.code}${err.opts.status ? ` HTTP ${err.opts.status}` : ""}`);
      } finally {
        clearTimeout(timer);
        budget.signal.removeEventListener("abort", onAbort);
      }
    }

    // Re-evaluate after probe failures: if another eligible unprobed provider remains AND >= 1 AI call left,
    // allow proceeding only when probes were budget-capped; if ZERO eligible routes remain, fail fast!
    const afterSnap = evaluateProviderAvailability({ providers: opts.providers, freshTtlMs: opts.freshTtlMs });
    if (afterSnap.eligibleRoutes.length > 0 && budget.canUse("ai")) {
      const remAfterProbe = budget.limits.ai - budget.used.ai;
      const nextRoute =
        (budget.providerFailuresUsed.gemini ?? 0) >= 1 && remAfterProbe <= 1
          ? (afterSnap.eligibleRoutes.find((r) => r.provider !== "gemini") ?? afterSnap.eligibleRoutes[0])
          : afterSnap.eligibleRoutes[0];
      return {
        available: true,
        verifiedBy: "eligible_unprobed",
        provider: nextRoute.provider,
        model: nextRoute.model,
        probesMade,
        attempts: probeAttempts,
        details,
      };
    }

    return {
      available: false,
      verifiedBy: "blocked",
      probesMade,
      attempts: probeAttempts,
      code: afterSnap.primaryBlockingCode || lastCode,
      message: "AI providers are currently unavailable.",
      retryAfterSeconds: afterSnap.soonestRetryAfterSeconds,
      details,
    };
  };

  if (opts.dedupKey) {
    const existing = inFlightProbeByKey.get(opts.dedupKey);
    if (existing) return existing;
    const p = runCheck().finally(() => {
      inFlightProbeByKey.delete(opts.dedupKey!);
    });
    inFlightProbeByKey.set(opts.dedupKey, p);
    return p;
  }

  return runCheck();
}
