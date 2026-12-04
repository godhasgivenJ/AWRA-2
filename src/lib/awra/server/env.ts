// Server-only configuration. Never import from client components. Keys are never logged or returned.
import { createHash } from "node:crypto";
import { providerHealth } from "./cache.ts";

const get = (k: string) => (process.env[k] ?? "").trim();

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

export type ProviderStatus = {
  id: string;
  label: string;
  role: string;
  configured: boolean;
  model?: string;
  note?: string;
  statusLabel?: string;
  availability?: "healthy" | "degraded" | "cooling_down" | "disabled" | "unconfirmed_skipped";
  lastSuccessAt?: string;
  latencyMs?: number;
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

  const healthFor = (provider: string, model: string, secret: string) => {
    const provWide = providerHealth.get(`${provider}:*`, configFingerprint(secret));
    const modelRec = providerHealth.get(`${provider}:${model}`, configFingerprint(secret, model));
    const active = provWide?.status === "cooling_down" || provWide?.status === "disabled" ? provWide : modelRec ?? provWide;
    const cooldownSeconds =
      active?.cooldownUntil && active.cooldownUntil > Date.now()
        ? Math.ceil((active.cooldownUntil - Date.now()) / 1000)
        : undefined;
    const lastSuccessAt = modelRec?.lastSuccessAt ?? provWide?.lastSuccessAt;
    const availability = active?.status ?? ("healthy" as const);
    const statusLabel =
      availability === "cooling_down"
        ? "Cooling down"
        : availability === "disabled"
          ? "Unavailable"
          : lastSuccessAt && availability === "healthy"
            ? "Available"
            : "Not yet tested";
    return {
      availability,
      statusLabel,
      lastSuccessAt,
      latencyMs: modelRec?.latencyMs ?? provWide?.latencyMs,
      cooldownSeconds,
      errorNote:
        active && active.status !== "healthy" && active.errorCategory
          ? `${active.status.replace("_", " ")} (${active.errorCategory}${cooldownSeconds ? `, ${cooldownSeconds}s remaining` : ""})`
          : undefined,
    };
  };

  const unconfirmedLabel = (model: string, reason: string) =>
    /tts|text-generation|gemini-3\.8-flash-lite/i.test(`${model} ${reason}`)
      ? "Unavailable for text generation"
      : "Unsupported model";

  const gem1Health = healthFor("gemini", gemPrimary, gemKey);
  const gem2Health = healthFor("gemini", gemNextLite, gemKey);
  const gem3Health = healthFor("gemini", gemFallback, gemKey);
  const groqHealth = healthFor("groq", groqModel, groqKey);
  const orHealth = healthFor("openrouter", orModel, orKey);

  return [
    {
      id: "gemini",
      label: "Gemini 3.8 Flash",
      role: "AI (1st)",
      configured: !!gemKey && gemPrimaryCheck.ok,
      model: gemPrimary,
      statusLabel: !gemKey ? "Not configured" : !gemPrimaryCheck.ok ? unconfirmedLabel(gemPrimary, gemPrimaryCheck.reason) : gem1Health.statusLabel,
      availability: !gemPrimaryCheck.ok ? "unconfirmed_skipped" : gem1Health.availability,
      lastSuccessAt: gem1Health.lastSuccessAt,
      latencyMs: gem1Health.latencyMs,
      cooldownSeconds: gem1Health.cooldownSeconds,
      note: !gemPrimaryCheck.ok ? gemPrimaryCheck.reason : gem1Health.errorNote,
      liveTested: !!gem1Health.lastSuccessAt,
    },
    {
      id: "gemini_flash_lite_next",
      label: "Gemini 3.8 Flash-Lite",
      role: "AI (2nd)",
      configured: !!gemKey && gemNextLiteCheck.ok,
      model: gemNextLite,
      statusLabel: !gemNextLiteCheck.ok ? unconfirmedLabel(gemNextLite, gemNextLiteCheck.reason) : !gemKey ? "Not configured" : gem2Health.statusLabel,
      availability: !gemNextLiteCheck.ok ? "unconfirmed_skipped" : gem2Health.availability,
      lastSuccessAt: gem2Health.lastSuccessAt,
      latencyMs: gem2Health.latencyMs,
      cooldownSeconds: gem2Health.cooldownSeconds,
      note: !gemNextLiteCheck.ok ? gemNextLiteCheck.reason : gem2Health.errorNote,
      liveTested: !!gem2Health.lastSuccessAt,
    },
    {
      id: "gemini_fallback",
      label: "Gemini 3.5 Flash-Lite",
      role: "AI (3rd)",
      configured: !!gemKey && gemFallbackCheck.ok,
      model: gemFallback,
      statusLabel: !gemKey ? "Not configured" : !gemFallbackCheck.ok ? unconfirmedLabel(gemFallback, gemFallbackCheck.reason) : gem3Health.statusLabel,
      availability: !gemFallbackCheck.ok ? "unconfirmed_skipped" : gem3Health.availability,
      lastSuccessAt: gem3Health.lastSuccessAt,
      latencyMs: gem3Health.latencyMs,
      cooldownSeconds: gem3Health.cooldownSeconds,
      note: !gemFallbackCheck.ok ? gemFallbackCheck.reason : gem3Health.errorNote,
      liveTested: !!gem3Health.lastSuccessAt,
    },
    {
      id: "groq",
      label: "Groq GPT-OSS 120B",
      role: "AI (4th)",
      configured: !!groqKey && groqCheck.ok,
      model: groqModel,
      statusLabel: !groqKey ? "Not configured" : !groqCheck.ok ? "Unsupported model" : groqHealth.statusLabel,
      availability: !groqCheck.ok ? "unconfirmed_skipped" : groqHealth.availability,
      lastSuccessAt: groqHealth.lastSuccessAt,
      latencyMs: groqHealth.latencyMs,
      cooldownSeconds: groqHealth.cooldownSeconds,
      note: !groqCheck.ok ? groqCheck.reason : groqHealth.errorNote,
      liveTested: !!groqHealth.lastSuccessAt,
    },
    {
      id: "openrouter",
      label: "OpenRouter Free",
      role: "AI (5th)",
      configured: !!orKey && orOk,
      model: orModel,
      statusLabel: !orKey ? "Not configured" : !orOk ? "Unsupported model" : orHealth.statusLabel,
      availability: !orOk ? "unconfirmed_skipped" : orHealth.availability,
      lastSuccessAt: orHealth.lastSuccessAt,
      latencyMs: orHealth.latencyMs,
      cooldownSeconds: orHealth.cooldownSeconds,
      note: orKey && !orOk ? "Model not free-tier; blocked by FREE_TIER_ONLY" : orHealth.errorNote,
      liveTested: !!orHealth.lastSuccessAt,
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
  const healthy = candidates.find((p) => p.availability === "healthy" || p.availability === "degraded");
  const chosen = healthy ?? candidates[0];
  return chosen ? { id: chosen.id, label: chosen.label, model: chosen.model } : null;
}
