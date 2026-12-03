import { Budget } from "./budget.ts";
import { caches } from "./cache.ts";
import { env } from "./env.ts";
import { AwraError, isAwraError } from "./errors.ts";

export type SearchMode = "company" | "product" | "pricing" | "competitors" | "recent" | "custom";
export type SearchResult = {
  title: string; url: string; domain: string; snippet: string; publishedDate?: string;
  accessDate: string; score?: number; provider: "tavily" | "firecrawl";
  /** Always a search snippet; never a full-page read. */
  contentKind: "search_snippet"; fullPageRead: false;
};
type Fetch = typeof fetch;

export function buildQuery(mode: SearchMode, subject: string, custom?: string): string {
  const s = subject.trim();
  switch (mode) {
    case "company": return `${s} company overview funding founders`;
    case "product": return `${s} product features how it works`;
    case "pricing": return `${s} pricing plans cost`;
    case "competitors": return `${s} competitors alternatives comparison`;
    case "recent": return `${s} latest news announcements`;
    default: return custom?.trim() || s;
  }
}

const domainOf = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return ""; } };
const validDate = (d: unknown) => (typeof d === "string" && !Number.isNaN(Date.parse(d)) ? d : undefined);

async function post(f: Fetch, url: string, key: string, body: unknown, provider: string, signal: AbortSignal) {
  const t = AbortSignal.timeout(15_000);
  let res: Response;
  try {
    res = await f(url, { method: "POST", signal: AbortSignal.any([signal, t]),
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` }, body: JSON.stringify(body) });
  } catch {
    if (signal.aborted) throw new AwraError("CANCELLED", "Research cancelled");
    throw new AwraError(t.aborted ? "TIMEOUT" : "PROVIDER_UNAVAILABLE", `${provider}: request failed`, { provider });
  }
  if (res.ok) return res.json();
  const o = { provider, status: res.status };
  if (res.status === 401 || res.status === 403) throw new AwraError("INVALID_CREDENTIALS", `${provider}: credentials rejected`, o);
  if (res.status === 429) throw new AwraError("RATE_LIMITED", `${provider}: rate limited`, o);
  if (res.status === 402 || res.status === 432 || res.status === 433) throw new AwraError("QUOTA_EXHAUSTED", `${provider}: quota exhausted`, o);
  if (res.status >= 500) throw new AwraError("PROVIDER_UNAVAILABLE", `${provider}: unavailable`, o);
  throw new AwraError("INVALID_REQUEST", `${provider}: request rejected (${res.status})`, o);
}

async function tavily(q: string, max: number, news: boolean, f: Fetch, signal: AbortSignal): Promise<SearchResult[]> {
  const j = await post(f, "https://api.tavily.com/search", env.tavilyKey(),
    { query: q, search_depth: "basic", max_results: max, include_answer: false, include_raw_content: false, ...(news ? { topic: "news" } : {}) }, "tavily", signal);
  const now = new Date().toISOString();
  return (j.results ?? []).filter((r: { url?: string }) => r.url).map((r: Record<string, unknown>) => ({
    title: String(r.title ?? ""), url: String(r.url), domain: domainOf(String(r.url)), snippet: String(r.content ?? ""),
    publishedDate: validDate(r.published_date), accessDate: now, score: typeof r.score === "number" ? r.score : undefined,
    provider: "tavily" as const, contentKind: "search_snippet" as const, fullPageRead: false as const,
  }));
}

async function firecrawlSearch(q: string, max: number, f: Fetch, signal: AbortSignal): Promise<SearchResult[]> {
  const j = await post(f, "https://api.firecrawl.dev/v2/search", env.firecrawlKey(), { query: q, limit: max }, "firecrawl", signal);
  const arr = Array.isArray(j.data) ? j.data : j.data?.web ?? [];
  const now = new Date().toISOString();
  return arr.filter((r: { url?: string }) => r.url).map((r: Record<string, unknown>) => ({
    title: String(r.title ?? ""), url: String(r.url), domain: domainOf(String(r.url)),
    snippet: String(r.description ?? r.snippet ?? ""), accessDate: now, provider: "firecrawl" as const,
    contentKind: "search_snippet" as const, fullPageRead: false as const,
  }));
}

/** Tavily primary, Firecrawl fallback. Each external request counts toward the search budget. */
export async function webSearch(mode: SearchMode, subject: string, budget: Budget,
  opts: { custom?: string; maxResults?: number; fetchImpl?: Fetch } = {}): Promise<{ results: SearchResult[]; cached: boolean; warnings: string[] }> {
  const f = opts.fetchImpl ?? fetch;
  const q = buildQuery(mode, subject, opts.custom);
  const max = Math.min(opts.maxResults ?? 5, 10);
  const key = `${mode}|${q.toLowerCase()}|${max}`;
  const hit = caches.search.get(key) as SearchResult[] | undefined;
  if (hit) return { results: hit, cached: true, warnings: [] };

  const warnings: string[] = [];
  const chain: ("tavily" | "firecrawl")[] = [];
  if (env.tavilyKey()) chain.push("tavily");
  if (env.firecrawlKey()) chain.push("firecrawl");
  if (!chain.length) throw new AwraError("MISSING_API_KEY", "No search provider configured (TAVILY_API_KEY or FIRECRAWL_API_KEY)");

  let last: AwraError | undefined;
  for (const p of chain) {
    if (caches.availability.get(p)) { warnings.push(`${p} cooling down`); continue; }
    budget.consume("search");
    if (p === "firecrawl") budget.consume("firecrawl"); // paid-capable provider: separately bounded
    try {
      const results = p === "tavily" ? await tavily(q, max, mode === "recent", f, budget.signal) : await firecrawlSearch(q, max, f, budget.signal);
      caches.search.set(key, results);
      return { results, cached: false, warnings };
    } catch (e) {
      if (!isAwraError(e)) throw e;
      if (e.code === "CANCELLED" || e.code === "INVALID_REQUEST") throw e;
      last = e; warnings.push(`${p} failed: ${e.code}`);
      caches.availability.set(p, { reason: e.code }, e.opts.retryAfterMs ?? (e.code === "QUOTA_EXHAUSTED" ? 3600_000 : 60_000));
    }
  }
  throw last ?? new AwraError("PROVIDER_UNAVAILABLE", "Search providers are cooling down");
}
