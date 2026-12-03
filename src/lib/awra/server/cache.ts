type Entry<T> = { v: T; exp: number };

/** Small bounded in-memory TTL cache (insertion-order eviction). Never store secrets in it. */
export class TtlCache<T> {
  private m = new Map<string, Entry<T>>();
  constructor(private max: number, private ttlMs: number) {}
  get(k: string): T | undefined {
    const e = this.m.get(k);
    if (!e) return undefined;
    if (e.exp < Date.now()) { this.m.delete(k); return undefined; }
    return e.v;
  }
  set(k: string, v: T, ttlMs = this.ttlMs) {
    this.m.delete(k);
    this.m.set(k, { v, exp: Date.now() + ttlMs });
    while (this.m.size > this.max) this.m.delete(this.m.keys().next().value as string);
  }
  clear() { this.m.clear(); }
}

const H = 3600_000;
export const caches = {
  extraction: new TtlCache<unknown>(100, 6 * H),   // pricing/news may change: consumers see fetchedAt
  links: new TtlCache<unknown>(100, 12 * H),
  search: new TtlCache<unknown>(100, 30 * 60_000), // short: news/pricing go stale quickly
  availability: new TtlCache<{ reason: string }>(50, 5 * 60_000), // provider cooldowns
};
