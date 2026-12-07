// Server-only configuration. Never import from client components. Keys are never logged or returned.
import { createHash } from "node:crypto";
import { providerHealth } from "./cache.ts";

const get = (k: string) => (process.env[k] ?? "").trim();

export const SERVER_INSTANCE_STARTED_AT = new Date().toISOString();

export function isServerlessRuntime(): boolean {
  return Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);
}

export const DEFAULT_MODELS = {
  geminiPrimary: "gemini-3.8-flash",
  geminiFlashLiteNext: "gemini-3.8-flash-lite",
  geminiFallback: "gemini-3.5-flash-lite",
  groq: "openai/gpt-oss-120b",
  openrouter: "openrouter/free",
} as const;

/**
 * Confirmed free-tier text-generation Gemini models per official Google AI Studio / Gemini API docs.
 * Note: `gemini-3.8-flash-lite` is NOT a confirmed general text-generation model in official docs
 * (only `gemini-3.8-flash-lite-tts` exists for speech generation), so it is intentionally excluded
 * and skipped when FREE_TIER_ONLY is enabled.
 */
const CONFIRMED_FREE_GEMINI_TEXT_MODELS = new Set([
  "gemini-3.8-flash",
  "gemini-3.6-flash",
  "gemini-3.5-flash-lite",
  "gemini-3.1-flash-lite",
  "gemini-2.5-flash",
  "gemini-2.5-flash-lite",
  "gemini-2.0-flash",
  "gemini-2.0-flash-lite",
]);

const CONFIRMED_FREE_GROQ_MODELS = new Set([
  "openai/gpt-oss-120b",
  "openai/gpt-oss-20b",
  "llama-3.3-70b-versatile",
  "llama-3.1-8b-instant",
  "gemma2-9b-it",
]);

export const env = {
  groqKey: () => get("GROQ_API_KEY"),
  geminiKey: () => get("GEMINI_API_KEY"),
  openrouterKey: () => get("OPENROUTER_API_KEY"),
  tavilyKey: () => get("TAVILY_API_KEY"),
  firecrawlKey: () => get("FIRECRAWL_API_KEY"),
  jinaKey: () => get("JINA_API_KEY"), // optional; Jina Reader works keyless at lower rate limits
  geminiModel: () => get("GEMINI_MODEL") || DEFAULT_MODELS.geminiPrimary,
  geminiFlashLiteModel: () => get("GEMINI_FLASH_LITE_MODEL") || DEFAULT_MODELS.geminiFlashLiteNext,
  geminiFallbackModel: () => get("GEMINI_FALLBACK_MODEL") || DEFAULT_MODELS.geminiFallback,
  groqModel: () => get("GROQ_MODEL") || DEFAULT_MODELS.groq,
  openrouterModel: () => get("OPENROUTER_MODEL") || DEFAULT_MODELS.openrouter,
  freeTierOnly: () => get("FREE_TIER_ONLY").toLowerCase() !== "false",
  /**
   * Public deployment safeguard: defaults to false on production/Vercel unless explicitly enabled.
   * Local development defaults to true unless explicitly set to "false".
   */
  liveResearchEnabled: () => {
    const raw = get("ENABLE_LIVE_RESEARCH").toLowerCase();
    if (raw === "true") return true;
    if (raw === "false") return false;
    return !process.env.VERCEL && process.env.NODE_ENV !== "production";
  },
  accessToken: () => get("AWRA_ACCESS_TOKEN"),
  jobTimeoutMs: () => {
    const raw = Number(get("RESEARCH_TIMEOUT_MS"));
    if (Number.isFinite(raw) && raw >= 10_000 && raw <= 300_000) return raw;
    return process.env.VERCEL ? 48_000 : 150_000;
  },
  maxResearchPerClientHour: () => Math.max(1, Number(get("RATE_LIMIT_RESEARCH_PER_HOUR")) || 6),
  maxAssistPerClientHour: () => Math.max(1, Number(get("RATE_LIMIT_ASSIST_PER_HOUR")) || 20),
  maxGlobalJobsHour: () => Math.max(1, Number(get("RATE_LIMIT_GLOBAL_PER_HOUR")) || 30),
};

/** Non-reversible short fingerprint used only to reset disabled-credential state when env vars change. */
export function configFingerprint(secret: string, model = ""): string {
  if (!secret) return `empty:${model}`;
  return createHash("sha256").update(`${secret.length}:${secret.slice(0, 3)}:${secret.slice(-2)}:${model}`).digest("hex").slice(0, 12);
}

/** Validates Gemini model ID for text generation & free-tier eligibility without making network calls. */
export function verifyGeminiModel(model: string): { ok: true; model: string } | { ok: false; reason: string } {
  const m = model.trim();
  if (!m) return { ok: false, reason: "Model ID is empty" };
  if (/(-tts|-audio|-image|^imagen|^veo)\b/i.test(m)) {
    return { ok: false, reason: `Skipped non-text model '${m}'` };
  }
  if (m.toLowerCase() === "gemini-3.8-flash-lite") {
    return {
      ok: false,
      reason: "Skipped unconfirmed model 'gemini-3.8-flash-lite' (official Gemini API docs only confirm 'gemini-3.8-flash-lite-tts' for speech; using 'gemini-3.5-flash-lite' for text Flash-Lite)",
    };
  }
  if (env.freeTierOnly()) {
    if (/\b(pro|ultra)\b/i.test(m)) {
      return { ok: false, reason: `Paid Gemini tier '${m}' blocked by FREE_TIER_ONLY` };
    }
    const allowTestModel = process.env.NODE_ENV !== "production" && m === "gemini-free-test";
    if (!CONFIRMED_FREE_GEMINI_TEXT_MODELS.has(m) && !allowTestModel) {
      return { ok: false, reason: `Unconfirmed free-tier Gemini model '${m}' skipped by FREE_TIER_ONLY` };
    }
  }
  return { ok: true, model: m };
}

/** Validates Groq model ID for free-tier text generation eligibility. */
export function verifyGroqModel(model: string): { ok: true; model: string } | { ok: false; reason: string } {
  const m = model.trim();
  if (!m) return { ok: false, reason: "GROQ_MODEL is empty" };
  if (/(whisper|tts|playai|orpheus)/i.test(m)) {
    return { ok: false, reason: `Non-text Groq model '${m}' skipped` };
  }
  if (env.freeTierOnly()) {
    const okPrefix = CONFIRMED_FREE_GROQ_MODELS.has(m) || /^(meta-llama|qwen|openai\/gpt-oss)/i.test(m);
    if (!okPrefix) {
      return { ok: false, reason: `Unconfirmed free-tier Groq model '${m}' blocked by FREE_TIER_ONLY` };
    }
  }
  return { ok: true, model: m };
}

/** Approved-model check. With FREE_TIER_ONLY, OpenRouter must be the free router or a ":free" model. */
export function openrouterModelApproved(model = env.openrouterModel()): boolean {
  const m = model.trim();
  if (!m) return false;
  return !env.freeTierOnly() || m === "openrouter/free" || m.endsWith(":free");
}

export type ProviderAvailability =
  | "operational"
  | "processing"
  | "configured"
  | "unknown_instance"
  | "rate_limited"
  | "cooling_down"
  | "invalid_response"
  | "config_error"
  | "unavailable"
  | "skipped"
  | "degraded";

export type ProviderStatus = {
  id: string;
  label: string;
  role: string;
  configured: boolean;
  eligible?: boolean;
  model?: string;
  note?: string;
  statusLabel?: string;
  availability?: ProviderAvailability;
  lastAttemptAt?: string;
  lastSuccessAt?: string;
  lastFailureAt?: string;
  lastOutcome?: string;
  /** Actual last successful request duration for this specific model (never polluted by failure timeouts or sibling models). */
  latencyMs?: number;
  lastFailureLatencyMs?: number;
  errorCategory?: string;
  cooldownUntil?: string;
  cooldownSeconds?: number;
  liveTested: boolean;
};

/** Safe-to-expose configuration & circuit-breaker summary (no secrets, zero live calls). */
export function providerStatuses(): ProviderStatus[] {
  const gemKey = env.geminiKey();
  const gemPrimary = env.geminiModel();
  const gemNextLite = env.geminiFlashLiteModel();
  const gemFallback = env.geminiFallbackModel();
  const groqKey = env.groqKey();
  const groqModel = env.groqModel();
  const orKey = env.openrouterKey();
  const orModel = env.openrouterModel();

  const gemPrimaryCheck = verifyGeminiModel(gemPrimary);
  const gemNextLiteCheck = verifyGeminiModel(gemNextLite);
  const gemFallbackCheck = verifyGeminiModel(gemFallback);
  const groqCheck = verifyGroqModel(groqModel);
  const orOk = openrouterModelApproved(orModel);

  const healthFor = (provider: string, model: string, secret: string, eligible: boolean) => {
    // Unsupported or unconfirmed models are excluded before execution and must NEVER inherit provider-wide latency/status.
    if (!eligible || !secret) {
      return {
        availability: "skipped" as ProviderAvailability,
        statusLabel: !secret ? "Not configured" : "Skipped",
        lastAttemptAt: undefined,
        lastSuccessAt: undefined,
        lastFailureAt: undefined,
        lastOutcome: undefined,
        latencyMs: undefined,
        lastFailureLatencyMs: undefined,
        errorCategory: undefined,
        cooldownUntil: undefined,
        cooldownSeconds: undefined,
        errorNote: undefined,
      };
    }

    const provWide = providerHealth.get(`${provider}:*`, configFingerprint(secret));
    const modelRec = providerHealth.get(`${provider}:${model}`, configFingerprint(secret, model));
    const provBlocking =
      provWide?.status === "cooling_down" ||
      provWide?.status === "rate_limited" ||
      provWide?.status === "disabled" ||
      provWide?.status === "config_error";
    const active = provBlocking ? provWide : modelRec ?? provWide;
    const now = Date.now();
    const cooldownUntilMs = active?.cooldownUntil && active.cooldownUntil > now ? active.cooldownUntil : undefined;
    const cooldownSeconds = cooldownUntilMs ? Math.ceil((cooldownUntilMs - now) / 1000) : undefined;

    // Strictly per-model success & latency so sibling models or provider-wide timeout failures never leak across models.
    const lastSuccessAt = modelRec?.lastSuccessAt;
    const latencyMs = modelRec?.lastSuccessLatencyMs;
    const lastAttemptAt = modelRec?.lastAttemptAt ?? (provBlocking ? provWide?.lastAttemptAt : undefined);
    const lastFailureAt = modelRec?.lastFailureAt ?? (provBlocking ? provWide?.lastFailureAt : undefined);
    const lastFailureLatencyMs = modelRec?.lastFailureLatencyMs ?? (provBlocking ? provWide?.lastFailureLatencyMs : undefined);
    const lastOutcome = active?.lastOutcome;
    const errorCategory = active && active.status !== "healthy" && active.status !== "processing" ? active.errorCategory : undefined;

    const rawStatus = active?.status;
    const serverless = isServerlessRuntime();
    let availability: ProviderAvailability;
    let statusLabel: string;

    if (!lastAttemptAt && !rawStatus) {
      if (serverless) {
        availability = "unknown_instance";
        statusLabel = "Unknown server-instance status";
      } else {
        availability = "configured";
        statusLabel = "Configured, not yet attempted";
      }
    } else if (rawStatus === "processing") {
      availability = "processing";
      statusLabel = "Processing";
    } else if (rawStatus === "config_error") {
      availability = "config_error";
      statusLabel = "Configuration error";
    } else if (rawStatus === "disabled") {
      availability = "unavailable";
      statusLabel = "Unavailable";
    } else if (rawStatus === "rate_limited" && cooldownUntilMs) {
      availability = "rate_limited";
      statusLabel = "Rate limited";
    } else if (rawStatus === "cooling_down" && cooldownUntilMs) {
      availability = "cooling_down";
      statusLabel = "Cooling down";
    } else if (rawStatus === "invalid_response") {
      availability = "invalid_response";
      statusLabel = "Invalid response";
    } else if (rawStatus === "healthy" && lastSuccessAt) {
      availability = "operational";
      statusLabel = "Operational";
    } else if (rawStatus === "degraded") {
      // Cooldown elapsed after a prior failure: eligible for retry, never falsely labelled "Not yet tested"!
      availability = "degraded";
      statusLabel = lastSuccessAt ? "Operational (recovered)" : "Cooling down elapsed (ready)";
    } else if (serverless) {
      availability = "unknown_instance";
      statusLabel = "Unknown server-instance status";
    } else {
      availability = "configured";
      statusLabel = "Configured, not yet attempted";
    }

    const detailParts: string[] = [];
    if (errorCategory) detailParts.push(errorCategory);
    if (cooldownSeconds) detailParts.push(`${cooldownSeconds}s remaining`);
    if (lastFailureAt && lastFailureLatencyMs !== undefined && (!lastSuccessAt || lastFailureAt >= lastSuccessAt)) {
      detailParts.push(`last failure ${lastFailureLatencyMs}ms`);
    }
    const errorNote =
      lastOutcome && availability !== "operational" && availability !== "configured" && availability !== "unknown_instance"
        ? `${lastOutcome}${cooldownSeconds ? ` (${cooldownSeconds}s remaining)` : ""}`
        : detailParts.length > 0
          ? `${statusLabel} (${detailParts.join(", ")})`
          : undefined;

    return {
      availability,
      statusLabel,
      lastAttemptAt,
      lastSuccessAt,
      lastFailureAt,
      lastOutcome,
      latencyMs,
      lastFailureLatencyMs,
      errorCategory,
      cooldownUntil: cooldownUntilMs ? new Date(cooldownUntilMs).toISOString() : undefined,
      cooldownSeconds,
      errorNote,
    };
  };

  const unconfirmedLabel = (model: string, reason: string) =>
    /tts|text-generation|gemini-3\.8-flash-lite/i.test(`${model} ${reason}`)
      ? "Skipped (unconfirmed)"
      : "Unavailable";

  const gem1Health = healthFor("gemini", gemPrimary, gemKey, gemPrimaryCheck.ok);
  const gem2Health = healthFor("gemini", gemNextLite, gemKey, gemNextLiteCheck.ok);
  const gem3Health = healthFor("gemini", gemFallback, gemKey, gemFallbackCheck.ok);
  const groqHealth = healthFor("groq", groqModel, groqKey, groqCheck.ok);
  const orHealth = healthFor("openrouter", orModel, orKey, orOk);

  return [
    {
      id: "gemini",
      label: "Gemini 3.8 Flash",
      role: "AI (1st)",
      configured: !!gemKey && gemPrimaryCheck.ok,
      eligible: gemPrimaryCheck.ok,
      model: gemPrimary,
      statusLabel: !gemKey ? "Not configured" : !gemPrimaryCheck.ok ? unconfirmedLabel(gemPrimary, gemPrimaryCheck.reason) : gem1Health.statusLabel,
      availability: !gemPrimaryCheck.ok ? "skipped" : gem1Health.availability,
      lastAttemptAt: gem1Health.lastAttemptAt,
      lastSuccessAt: gem1Health.lastSuccessAt,
      lastFailureAt: gem1Health.lastFailureAt,
      lastOutcome: gem1Health.lastOutcome,
      latencyMs: gem1Health.latencyMs,
      lastFailureLatencyMs: gem1Health.lastFailureLatencyMs,
      errorCategory: gem1Health.errorCategory,
      cooldownUntil: gem1Health.cooldownUntil,
      cooldownSeconds: gem1Health.cooldownSeconds,
      note: !gemPrimaryCheck.ok ? gemPrimaryCheck.reason : gem1Health.errorNote,
      liveTested: !!gem1Health.lastAttemptAt,
    },
    {
      id: "gemini_flash_lite_next",
      label: "Gemini 3.8 Flash-Lite",
      role: "AI (2nd)",
      configured: !!gemKey && gemNextLiteCheck.ok,
      eligible: gemNextLiteCheck.ok,
      model: gemNextLite,
      statusLabel: !gemNextLiteCheck.ok ? unconfirmedLabel(gemNextLite, gemNextLiteCheck.reason) : !gemKey ? "Not configured" : gem2Health.statusLabel,
      availability: !gemNextLiteCheck.ok ? "skipped" : gem2Health.availability,
      lastAttemptAt: gem2Health.lastAttemptAt,
      lastSuccessAt: gem2Health.lastSuccessAt,
      lastFailureAt: gem2Health.lastFailureAt,
      lastOutcome: gem2Health.lastOutcome,
      latencyMs: gem2Health.latencyMs,
      lastFailureLatencyMs: gem2Health.lastFailureLatencyMs,
      errorCategory: gem2Health.errorCategory,
      cooldownUntil: gem2Health.cooldownUntil,
      cooldownSeconds: gem2Health.cooldownSeconds,
      note: !gemNextLiteCheck.ok ? gemNextLiteCheck.reason : gem2Health.errorNote,
      liveTested: !!gem2Health.lastAttemptAt,
    },
    {
      id: "gemini_fallback",
      label: "Gemini 3.5 Flash-Lite",
      role: "AI (3rd)",
      configured: !!gemKey && gemFallbackCheck.ok,
      eligible: gemFallbackCheck.ok,
      model: gemFallback,
      statusLabel: !gemKey ? "Not configured" : !gemFallbackCheck.ok ? unconfirmedLabel(gemFallback, gemFallbackCheck.reason) : gem3Health.statusLabel,
      availability: !gemFallbackCheck.ok ? "skipped" : gem3Health.availability,
      lastAttemptAt: gem3Health.lastAttemptAt,
      lastSuccessAt: gem3Health.lastSuccessAt,
      lastFailureAt: gem3Health.lastFailureAt,
      lastOutcome: gem3Health.lastOutcome,
      latencyMs: gem3Health.latencyMs,
      lastFailureLatencyMs: gem3Health.lastFailureLatencyMs,
      errorCategory: gem3Health.errorCategory,
      cooldownUntil: gem3Health.cooldownUntil,
      cooldownSeconds: gem3Health.cooldownSeconds,
      note: !gemFallbackCheck.ok ? gemFallbackCheck.reason : gem3Health.errorNote,
      liveTested: !!gem3Health.lastAttemptAt,
    },
    {
      id: "groq",
      label: "Groq GPT-OSS 120B",
      role: "AI (4th)",
      configured: !!groqKey && groqCheck.ok,
      eligible: groqCheck.ok,
      model: groqModel,
      statusLabel: !groqKey ? "Not configured" : !groqCheck.ok ? "Unavailable" : groqHealth.statusLabel,
      availability: !groqCheck.ok ? "skipped" : groqHealth.availability,
      lastAttemptAt: groqHealth.lastAttemptAt,
      lastSuccessAt: groqHealth.lastSuccessAt,
      lastFailureAt: groqHealth.lastFailureAt,
      lastOutcome: groqHealth.lastOutcome,
      latencyMs: groqHealth.latencyMs,
      lastFailureLatencyMs: groqHealth.lastFailureLatencyMs,
      errorCategory: groqHealth.errorCategory,
      cooldownUntil: groqHealth.cooldownUntil,
      cooldownSeconds: groqHealth.cooldownSeconds,
      note: !groqCheck.ok ? groqCheck.reason : groqHealth.errorNote,
      liveTested: !!groqHealth.lastAttemptAt,
    },
    {
      id: "openrouter",
      label: "OpenRouter Free",
      role: "AI (5th)",
      configured: !!orKey && orOk,
      eligible: orOk,
      model: orModel,
      statusLabel: !orKey ? "Not configured" : !orOk ? "Unavailable" : orHealth.statusLabel,
      availability: !orOk ? "skipped" : orHealth.availability,
      lastAttemptAt: orHealth.lastAttemptAt,
      lastSuccessAt: orHealth.lastSuccessAt,
      lastFailureAt: orHealth.lastFailureAt,
      lastOutcome: orHealth.lastOutcome,
      latencyMs: orHealth.latencyMs,
      lastFailureLatencyMs: orHealth.lastFailureLatencyMs,
      errorCategory: orHealth.errorCategory,
      cooldownUntil: orHealth.cooldownUntil,
      cooldownSeconds: orHealth.cooldownSeconds,
      note: orKey && !orOk ? "Model not free-tier; blocked by FREE_TIER_ONLY" : orHealth.errorNote,
      liveTested: !!orHealth.lastAttemptAt,
    },
    {
      id: "tavily",
      label: "Tavily",
      role: "Search (primary)",
      configured: !!env.tavilyKey(),
      statusLabel: env.tavilyKey() ? "Configured" : "Not configured",
      liveTested: false,
    },
    {
      id: "firecrawl",
      label: "Firecrawl",
      role: "Search/extract (fallback)",
      configured: !!env.firecrawlKey(),
      statusLabel: env.firecrawlKey() ? "Configured" : "Not configured",
      liveTested: false,
    },
  ];
}

export const AI_STATUS_IDS = ["gemini", "gemini_flash_lite_next", "gemini_fallback", "groq", "openrouter"] as const;

export function hasConfiguredAiProvider(): boolean {
  return providerStatuses().some((p) => (AI_STATUS_IDS as readonly string[]).includes(p.id) && p.configured);
}

export function preferredAiProvider(): { id: string; label: string; model?: string } | null {
  const candidates = providerStatuses().filter(
    (p) => (AI_STATUS_IDS as readonly string[]).includes(p.id) && p.configured,
  );
  const eligible = candidates.find(
    (p) =>
      p.availability === "operational" ||
      p.availability === "configured" ||
      p.availability === "unknown_instance" ||
      p.availability === "processing" ||
      p.availability === "degraded" ||
      p.availability === "invalid_response",
  );
  const chosen = eligible ?? candidates[0];
  return chosen ? { id: chosen.id, label: chosen.label, model: chosen.model } : null;
}
