type Entry<T> = { v: T; exp: number };

/** Small bounded in-memory TTL cache (insertion-order eviction). Never store secrets in it. */
export class TtlCache<T> {
  private m = new Map<string, Entry<T>>();
  private onClearHooks: (() => void)[] = [];
  constructor(private max: number, private ttlMs: number) {}
  get(k: string): T | undefined {
    const e = this.m.get(k);
    if (!e) return undefined;
    if (e.exp < Date.now()) { this.m.delete(k); return undefined; }
    return e.v;
  }
  getWithExpiry(k: string): { value: T; expiresAt: number } | undefined {
    const e = this.m.get(k);
    if (!e) return undefined;
    if (e.exp < Date.now()) { this.m.delete(k); return undefined; }
    return { value: e.v, expiresAt: e.exp };
  }
  set(k: string, v: T, ttlMs = this.ttlMs) {
    this.m.delete(k);
    this.m.set(k, { v, exp: Date.now() + ttlMs });
    while (this.m.size > this.max) this.m.delete(this.m.keys().next().value as string);
  }
  delete(k: string) {
    this.m.delete(k);
  }
  onClear(fn: () => void) {
    this.onClearHooks.push(fn);
  }
  clear() {
    this.m.clear();
    for (const fn of this.onClearHooks) fn();
  }
}

export type HealthStatus =
  | "healthy"
  | "processing"
  | "rate_limited"
  | "cooling_down"
  | "invalid_response"
  | "config_error"
  | "degraded"
  | "disabled";

export type ProviderHealthRecord = {
  targetKey: string; // e.g. "gemini:gemini-3.8-flash", "gemini:*", "groq:openai/gpt-oss-120b"
  provider: string;
  model?: string;
  status: HealthStatus;
  inFlight?: boolean;
  lastAttemptAt?: string;
  lastSuccessAt?: string;
  lastSuccessLatencyMs?: number;
  lastFailureAt?: string;
  lastFailureLatencyMs?: number;
  lastOutcome?: string;
  errorCategory?: string;
  cooldownUntil?: number;
  /** Strictly the last successful request latency for this specific model (never polluted by timeout failures). */
  latencyMs?: number;
  configTag?: string; // allows automatic recovery if env credentials/model ID change
};

class ProviderHealthStore {
  private records = new Map<string, ProviderHealthRecord>();

  get(key: string, currentConfigTag?: string): ProviderHealthRecord | undefined {
    const rec = this.records.get(key);
    if (!rec) return undefined;
    // Automatically restore disabled / config_error entries once configuration is updated
    if ((rec.status === "disabled" || rec.status === "config_error") && currentConfigTag && rec.configTag && rec.configTag !== currentConfigTag) {
      this.records.delete(key);
      return undefined;
    }
    // Automatically expire timed cooldowns so higher-priority providers regain eligibility once cooldown elapses
    if (rec.cooldownUntil && Date.now() >= rec.cooldownUntil) {
      const expired: ProviderHealthRecord = {
        ...rec,
        status: rec.inFlight ? "processing" : "degraded",
        cooldownUntil: undefined,
      };
      this.records.set(key, expired);
      return expired;
    }
    return rec;
  }

  isBlocked(key: string, currentConfigTag?: string): { blocked: true; reason: string; retryAfterMs?: number } | { blocked: false } {
    const rec = this.get(key, currentConfigTag);
    if (!rec) return { blocked: false };
    if (rec.status === "disabled" || rec.status === "config_error") {
      return { blocked: true, reason: rec.errorCategory ?? rec.status };
    }
    if ((rec.status === "cooling_down" || rec.status === "rate_limited") && rec.cooldownUntil && rec.cooldownUntil > Date.now()) {
      return {
        blocked: true,
        reason: rec.errorCategory ?? rec.status,
        retryAfterMs: rec.cooldownUntil - Date.now(),
      };
    }
    return { blocked: false };
  }

  markProcessing(key: string, provider: string, model: string | undefined, configTag?: string) {
    const prev = this.records.get(key);
    const nowIso = new Date().toISOString();
    this.records.set(key, {
      ...prev,
      targetKey: key,
      provider,
      model,
      status: "processing",
      inFlight: true,
      lastAttemptAt: nowIso,
      configTag: configTag ?? prev?.configTag,
    });
  }

  recordSuccess(key: string, provider: string, model: string | undefined, latencyMs: number, configTag?: string) {
    const prev = this.records.get(key);
    const nowIso = new Date().toISOString();
    const rounded = Math.max(0, Math.round(latencyMs));
    this.records.set(key, {
      ...prev,
      targetKey: key,
      provider,
      model,
      status: "healthy",
      inFlight: false,
      lastAttemptAt: nowIso,
      lastSuccessAt: nowIso,
      lastSuccessLatencyMs: rounded,
      lastOutcome: `Operational (last request succeeded in ${rounded}ms)`,
      cooldownUntil: undefined,
      errorCategory: undefined,
      latencyMs: rounded,
      configTag,
    });
  }

  clearProviderCooldown(key: string, provider: string, configTag?: string) {
    const prev = this.records.get(key);
    const nowIso = new Date().toISOString();
    this.records.set(key, {
      ...prev,
      targetKey: key,
      provider,
      model: undefined,
      status: "healthy",
      inFlight: false,
      lastAttemptAt: nowIso,
      cooldownUntil: undefined,
      errorCategory: undefined,
      configTag: configTag ?? prev?.configTag,
    });
  }

  recordFailure(params: {
    key: string;
    provider: string;
    model?: string;
    category: string;
    status?: Exclude<HealthStatus, "healthy" | "processing">;
    cooldownMs?: number;
    disableUntilConfigChange?: boolean;
    latencyMs?: number;
    outcome?: string;
    configTag?: string;
  }) {
    const prev = this.records.get(params.key);
    const now = Date.now();
    const nowIso = new Date(now).toISOString();
    const failLatency = params.latencyMs !== undefined ? Math.max(0, Math.round(params.latencyMs)) : undefined;
    const derivedStatus: HealthStatus =
      params.status ??
      (params.disableUntilConfigChange
        ? "disabled"
        : params.cooldownMs
          ? params.category === "RATE_LIMITED"
            ? "rate_limited"
            : "cooling_down"
          : "degraded");
    this.records.set(params.key, {
      ...prev,
      targetKey: params.key,
      provider: params.provider,
      model: params.model,
      status: derivedStatus,
      inFlight: false,
      lastAttemptAt: nowIso,
      lastFailureAt: nowIso,
      lastFailureLatencyMs: failLatency ?? prev?.lastFailureLatencyMs,
      lastOutcome:
        params.outcome ??
        `${params.category}${failLatency !== undefined ? ` after ${failLatency}ms` : ""}`,
      errorCategory: params.category,
      cooldownUntil: params.cooldownMs ? now + params.cooldownMs : undefined,
      // Keep healthy latencyMs strictly bound to prior real successes (never overwrite with failure timings)
      latencyMs: prev?.lastSuccessLatencyMs,
      configTag: params.configTag ?? prev?.configTag,
    });
  }

  snapshot(): ProviderHealthRecord[] {
    const out: ProviderHealthRecord[] = [];
    for (const k of [...this.records.keys()]) {
      const rec = this.get(k);
      if (rec) out.push(rec);
    }
    return out;
  }

  clear() {
    this.records.clear();
  }
}

const H = 3600_000;
const availability = new TtlCache<{ reason: string }>(80, 5 * 60_000);
export const providerHealth = new ProviderHealthStore();
availability.onClear(() => providerHealth.clear());

export const caches = {
  extraction: new TtlCache<unknown>(100, 6 * H),
  links: new TtlCache<unknown>(100, 12 * H),
  search: new TtlCache<unknown>(100, 30 * 60_000),
  availability,
  schemaCompat: new TtlCache<{ plainJsonOnly: true }>(30, 12 * H),
};
