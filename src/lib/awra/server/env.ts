// Server-only configuration. Never import from client components. Keys are never logged or returned.
const get = (k: string) => (process.env[k] ?? "").trim();

export const env = {
  groqKey: () => get("GROQ_API_KEY"),
  geminiKey: () => get("GEMINI_API_KEY"),
  openrouterKey: () => get("OPENROUTER_API_KEY"),
  tavilyKey: () => get("TAVILY_API_KEY"),
  firecrawlKey: () => get("FIRECRAWL_API_KEY"),
  jinaKey: () => get("JINA_API_KEY"), // optional; Jina Reader works keyless at lower rate limits
  groqModel: () => get("GROQ_MODEL") || "openai/gpt-oss-120b",
  geminiModel: () => get("GEMINI_MODEL"), // must be set explicitly: not every Gemini model is free
  openrouterModel: () => get("OPENROUTER_MODEL") || "openrouter/free",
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

/** Approved-model check. With FREE_TIER_ONLY, OpenRouter must be the free router or a ":free" model. */
export function openrouterModelApproved(): boolean {
  const m = env.openrouterModel();
  return !env.freeTierOnly() || m === "openrouter/free" || m.endsWith(":free");
}

export type ProviderStatus = {
  id: string; label: string; role: string; configured: boolean; model?: string;
  note?: string; liveTested: false;
};

/** Safe-to-expose configuration summary (no secrets). */
export function providerStatuses(): ProviderStatus[] {
  const s = (id: string, label: string, role: string, configured: boolean, model?: string, note?: string): ProviderStatus =>
    ({ id, label, role, configured, model, note, liveTested: false });
  return [
    s("groq", "Groq", "AI (1st)", !!env.groqKey(), env.groqModel()),
    s("gemini", "Gemini", "AI (2nd)", !!env.geminiKey() && !!env.geminiModel(), env.geminiModel() || undefined,
      env.geminiKey() && !env.geminiModel() ? "Set GEMINI_MODEL to an approved free-tier model" : undefined),
    s("openrouter", "OpenRouter", "AI (3rd)", !!env.openrouterKey() && openrouterModelApproved(), env.openrouterModel(),
      env.openrouterKey() && !openrouterModelApproved() ? "Model not free-tier; blocked by FREE_TIER_ONLY" : undefined),
    s("tavily", "Tavily", "Search (primary)", !!env.tavilyKey()),
    s("firecrawl", "Firecrawl", "Search/extract (fallback)", !!env.firecrawlKey()),
  ];
}

export function preferredAiProvider(): { id: string; label: string; model?: string } | null {
  const first = providerStatuses().find((p) => ["groq", "gemini", "openrouter"].includes(p.id) && p.configured);
  return first ? { id: first.id, label: first.label, model: first.model } : null;
}
