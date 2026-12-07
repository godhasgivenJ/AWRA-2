import { AwraError } from "./errors.ts";

export type Depth = "quick" | "standard" | "deep";
export type Kind = "page" | "search" | "ai" | "firecrawl" | "externalExtract" | "pdf";

export const DEFAULT_BUDGET_LIMITS: Record<Depth, Record<Kind, number>> = {
  quick:    { page: 5,  search: 2,  ai: 2, firecrawl: 1, externalExtract: 2, pdf: 1 },
  standard: { page: 12, search: 5,  ai: 4, firecrawl: 3, externalExtract: 4, pdf: 2 },
  deep:     { page: 25, search: 10, ai: 7, firecrawl: 5, externalExtract: 6, pdf: 4 },
};

function resolveConfiguredLimits(depth: Depth, overrides?: Partial<Record<Kind, number>>): Record<Kind, number> {
  const base = { ...DEFAULT_BUDGET_LIMITS[depth] };
  const prefix = `AWRA_BUDGET_${depth.toUpperCase()}_`;
  const envMap: Partial<Record<Kind, string>> = {
    page: process.env[`${prefix}PAGES`],
    search: process.env[`${prefix}SEARCHES`],
    ai: process.env[`${prefix}AI`],
    pdf: process.env[`${prefix}PDFS`],
  };
  for (const [k, raw] of Object.entries(envMap) as [Kind, string | undefined][]) {
    const parsed = raw ? Number(raw) : NaN;
    if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 40) base[k] = Math.floor(parsed);
  }
  if (overrides) {
    for (const [k, v] of Object.entries(overrides) as [Kind, number | undefined][]) {
      if (typeof v === "number" && Number.isFinite(v) && v >= 0) base[k] = Math.floor(v);
    }
  }
  return base;
}

/** Per-report budget. Every live attempt (including fallbacks/retries) must call consume() before the request. */
export class Budget {
  readonly limits: Record<Kind, number>;
  used: Record<Kind, number> = { page: 0, search: 0, ai: 0, firecrawl: 0, externalExtract: 0, pdf: 0 };
  pagesRetrieved = 0;
  cachedSearchReuses = 0;
  cachedPageReuses = 0;
  availabilityChecks = 0;
  providerFailuresUsed: Record<string, number> = {};
  estInputTokens = 0;
  reportedUsage = { input: 0, output: 0, total: 0 };
  researchProviders = {
    tavilySearches: 0,
    firecrawlSearches: 0,
    nativeFetchReads: 0,
    cheerioExtractions: 0,
    jinaReaderExtractions: 0,
    firecrawlExtractions: 0,
    failedPageReads: 0,
    externalExtractionFallbacks: 0,
  };
  warnings: string[] = [];
  private ctl = new AbortController();
  private startedAt = Date.now();
  private jobDeadlineAt?: number;

  constructor(public depth: Depth = "quick", overrides?: Partial<Record<Kind, number>>) {
    this.limits = resolveConfiguredLimits(depth, overrides);
  }

  get signal() { return this.ctl.signal; }
  cancel() { this.ctl.abort(); }

  /** Sets a job-level execution deadline used to partition collection vs AI synthesis time safely. */
  setJobDeadline(maxDurationMs?: number) {
    if (maxDurationMs && maxDurationMs > 0) {
      this.startedAt = Date.now();
      this.jobDeadlineAt = this.startedAt + maxDurationMs;
    }
  }

  /** Remaining milliseconds until the overall research job deadline (Infinity when unbounded). */
  remainingJobMs(): number {
    if (!this.jobDeadlineAt) return Number.POSITIVE_INFINITY;
    return Math.max(0, this.jobDeadlineAt - Date.now());
  }

  /**
   * Remaining milliseconds available for collection/search BEFORE entering the reserved AI synthesis window.
   * Ensures slow websites cannot starve external search, AI fallback, or final report generation.
   */
  remainingCollectionMs(aiReserveMs = 26_000): number {
    if (!this.jobDeadlineAt) return Number.POSITIVE_INFINITY;
    const total = Math.max(1, this.jobDeadlineAt - this.startedAt);
    const reserve = Math.min(aiReserveMs, Math.floor(total * 0.45));
    return Math.max(0, this.jobDeadlineAt - reserve - Date.now());
  }

  /** Bounded per-request timeout that never exceeds the allowed remaining phase/job window. */
  boundedTimeout(desiredMs: number, opts: { phase?: "collection" | "ai"; minMs?: number; aiReserveMs?: number } = {}): number {
    const phase = opts.phase ?? "collection";
    const minMs = opts.minMs ?? 2_500;
    const rem = phase === "collection" ? this.remainingCollectionMs(opts.aiReserveMs) : Math.max(0, this.remainingJobMs() - 2_000);
    if (!Number.isFinite(rem)) return desiredMs;
    return Math.max(minMs, Math.min(desiredMs, rem));
  }

  consume(kind: Kind, n = 1) {
    if (this.ctl.signal.aborted) throw new AwraError("CANCELLED", "Research cancelled");
    if (this.used[kind] + n > this.limits[kind]) {
      const msg = `Research budget exhausted for ${kind} (${this.limits[kind]} allowed)`;
      if (!this.warnings.includes(msg)) this.warnings.push(msg);
      throw new AwraError("BUDGET_EXHAUSTED", msg);
    }
    this.used[kind] += n;
  }
  canUse(kind: Kind) { return this.used[kind] < this.limits[kind] && !this.ctl.signal.aborted; }
  recordCachedSearch() { this.cachedSearchReuses++; }
  recordCachedPage() { this.cachedPageReuses++; }
  recordAvailabilityCheck() { this.availabilityChecks++; }
  recordProviderFailure(provider: string) {
    this.providerFailuresUsed[provider] = (this.providerFailuresUsed[provider] ?? 0) + 1;
  }
  addEstimatedTokens(chars: number) { this.estInputTokens += Math.ceil(chars / 4); }
  addUsage(u?: { input?: number; output?: number; total?: number }) {
    if (!u) return;
    this.reportedUsage.input += u.input ?? 0;
    this.reportedUsage.output += u.output ?? 0;
    this.reportedUsage.total += u.total ?? (u.input ?? 0) + (u.output ?? 0);
  }
  summary() {
    return { depth: this.depth, limits: this.limits, used: this.used, pagesRetrieved: this.pagesRetrieved,
      estInputTokens: this.estInputTokens, reportedUsage: this.reportedUsage, warnings: this.warnings };
  }
}
