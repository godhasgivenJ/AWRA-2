import { resolveEntityInfo } from "../modes.ts";
import { Budget } from "./budget.ts";
import { caches } from "./cache.ts";
import { env } from "./env.ts";
import { AwraError, isAwraError } from "./errors.ts";

export type SearchMode = "company" | "product" | "pricing" | "competitors" | "recent" | "custom";
export type SearchResult = {
  title: string;
  url: string;
  domain: string;
  snippet: string;
  publishedDate?: string;
  accessDate: string;
  score?: number;
  relevanceScore?: number;
  provider: "tavily" | "firecrawl";
  /** Always a search snippet; never a full-page read. */
  contentKind: "search_snippet";
  fullPageRead: false;
};
type Fetch = typeof fetch;

export function buildQuery(mode: SearchMode, subject: string, custom?: string): string {
  const s = subject.trim();
  const ent = /\.[a-z]{2,}/i.test(s) && !s.includes(" ") ? resolveEntityInfo(s).queryAnchor : s;
  switch (mode) {
    case "company": return `${ent} company overview founders leadership funding`;
    case "product": return `${ent} product features capabilities workflow`;
    case "pricing": return `${ent} official pricing plans tiers cost`;
    case "competitors": return `${ent} direct competitors alternatives comparison`;
    case "recent": return `${ent} latest product announcements news`;
    default: return custom?.trim() || ent;
  }
}

const domainOf = (u: string) => {
  try {
    return new URL(u).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
};
const validDate = (d: unknown) => (typeof d === "string" && !Number.isNaN(Date.parse(d)) ? d : undefined);

/**
 * Patterns catching SEO / GEO / prompt-marketing spam that mentions an AI/platform name
 * only as a channel for *other* brands (e.g. "how brands rank in ChatGPT", "brand visibility in ChatGPT",
 * "50 prompts for marketing your brand with...").
 */
const UNRELATED_BRAND_SEO_NOISE = new RegExp(
  [
    "\\b(?:how\\s+(?:to\\s+)?(?:get\\s+)?(?:your\\s+)?brands?\\s+(?:to\\s+)?(?:appear|rank|show\\s+up|get\\s+cited|get\\s+mentioned)\\s+in)\\b",
    "\\b(?:brand\\s+(?:visibility|mentions?|tracking|monitoring|optimization|seo|geo)\\s+(?:in|on|for|across))\\b",
    "\\b(?:rank(?:ing)?\\s+your\\s+(?:brand|website|business|company)\\s+(?:in|on))\\b",
    "\\b(?:generative\\s+engine\\s+optimization|ai\\s+search\\s+visibility|llm\\s+seo|geo\\s+strategy)\\b",
    "\\b(?:\\d+\\s+(?:best\\s+)?prompts?\\s+for\\s+(?:branding|marketing|copywriting|social\\s+media|seo))\\b",
    "\\b(?:how\\s+to\\s+use\\s+[a-z0-9.-]+\\s+(?:for|to\\s+build)\\s+your\\s+(?:brand|small\\s+business|agency))\\b",
  ].join("|"),
  "i",
);

const LOW_VALUE_DOMAINS = /(pinterest\.|tiktok\.com|instagram\.com\/p\/|facebook\.com\/login|coupon|promo-code|discountcode)/i;
const REPUTABLE_INDEPENDENT = /(techcrunch|reuters|bloomberg|theverge|wsj|ft\.com|forbes|cnbc|nytimes|wired|arstechnica|venturebeat|g2\.com|capterra|trustradius|gartner|forrester|wikipedia\.org)/i;

/**
 * Deterministic relevance scorer anchoring search results to the target entity & domain.
 * Rejects SEO articles about how third-party brands can appear inside the researched platform.
 */
export function scoreSearchResultRelevance(
  r: Pick<SearchResult, "title" | "url" | "domain" | "snippet">,
  targetDomains: string[],
  entityTerms: string[],
): number {
  const dom = r.domain.toLowerCase();
  const hay = `${r.title} ${r.snippet}`.toLowerCase();
  const titleLow = r.title.toLowerCase();
  const urlLow = r.url.toLowerCase();

  if (!dom || LOW_VALUE_DOMAINS.test(urlLow)) return -5;

  const isOfficial = targetDomains.some((d) => {
    const clean = d.toLowerCase().replace(/^www\./, "");
    return clean && (dom === clean || dom.endsWith("." + clean));
  });
  const isKnownAlias = entityTerms.some((t) => t.includes(".") && (dom === t || dom.endsWith("." + t)));

  if (isOfficial || isKnownAlias) return 12;

  // Reject unrelated "how to get your brand mentioned/ranked in X" SEO articles
  if (UNRELATED_BRAND_SEO_NOISE.test(r.title) || UNRELATED_BRAND_SEO_NOISE.test(r.snippet)) {
    return -6;
  }

  const normalizedTerms = entityTerms
    .map((t) => t.toLowerCase().trim())
    .filter((t) => t.length >= 2);

  const inTitle = normalizedTerms.some((t) => titleLow.includes(t));
  const inUrl = normalizedTerms.some((t) => urlLow.includes(t.replace(/\s+/g, "-")) || urlLow.includes(t.replace(/\s+/g, "")));
  const inSnippet = normalizedTerms.some((t) => hay.includes(t));

  if (!inTitle && !inUrl && !inSnippet) return -3;

  let score = 0;
  if (inTitle) score += 4;
  if (inUrl) score += 2;
  if (inSnippet) score += 2;
  if (REPUTABLE_INDEPENDENT.test(dom)) score += 2;

  // Penalize generic prompt/tutorial listicles that aren't analyzing the entity itself
  if (/\b(cheat\s*sheet|top\s+\d+\s+prompts|prompt\s+engineering\s+guide|tutorial\s+for\s+beginners)\b/i.test(r.title)) {
    score -= 4;
  }

  return score;
}

export function filterRelevantSearchResults(
  results: SearchResult[],
  subjectOrDomain: string,
  extraDomains: string[] = [],
  extraEntityTerms: string[] = [],
): { accepted: SearchResult[]; rejectedCount: number } {
  const ent = resolveEntityInfo(subjectOrDomain);
  const domains = [...new Set([ent.domain, ...extraDomains.map((d) => d.toLowerCase().replace(/^www\./, ""))])].filter(
    (d) => d.includes("."),
  );
  const terms = [...new Set([...ent.terms, subjectOrDomain.toLowerCase(), ...extraEntityTerms.map((t) => t.toLowerCase())])].filter(
    (t) => t.length >= 2,
  );

  const accepted: SearchResult[] = [];
  let rejectedCount = 0;
  for (const r of results) {
    const rel = scoreSearchResultRelevance(r, domains, terms);
    if (rel <= 0) {
      rejectedCount++;
      continue;
    }
    accepted.push({ ...r, relevanceScore: rel });
  }
  accepted.sort((a, b) => (b.relevanceScore ?? 0) - (a.relevanceScore ?? 0) || (b.score ?? 0) - (a.score ?? 0));
  return { accepted, rejectedCount };
}

async function post(f: Fetch, url: string, key: string, body: unknown, provider: string, signal: AbortSignal) {
  const t = AbortSignal.timeout(15_000);
  let res: Response;
  try {
    res = await f(url, {
      method: "POST",
      signal: AbortSignal.any([signal, t]),
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify(body),
    });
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
  const j = await post(
    f,
    "https://api.tavily.com/search",
    env.tavilyKey(),
    { query: q, search_depth: "basic", max_results: max, include_answer: false, include_raw_content: false, ...(news ? { topic: "news" } : {}) },
    "tavily",
    signal,
  );
  const now = new Date().toISOString();
  return (j.results ?? [])
    .filter((r: { url?: string }) => r.url)
    .map((r: Record<string, unknown>) => ({
      title: String(r.title ?? "").trim(),
      url: String(r.url),
      domain: domainOf(String(r.url)),
      snippet: String(r.content ?? "").trim(),
      publishedDate: validDate(r.published_date),
      accessDate: now,
      score: typeof r.score === "number" ? r.score : undefined,
      provider: "tavily" as const,
      contentKind: "search_snippet" as const,
      fullPageRead: false as const,
    }));
}

async function firecrawlSearch(q: string, max: number, f: Fetch, signal: AbortSignal): Promise<SearchResult[]> {
  const j = await post(f, "https://api.firecrawl.dev/v2/search", env.firecrawlKey(), { query: q, limit: max }, "firecrawl", signal);
  const arr = Array.isArray(j.data) ? j.data : j.data?.web ?? [];
  const now = new Date().toISOString();
  return arr
    .filter((r: { url?: string }) => r.url)
    .map((r: Record<string, unknown>) => ({
      title: String(r.title ?? "").trim(),
      url: String(r.url),
      domain: domainOf(String(r.url)),
      snippet: String(r.description ?? r.snippet ?? "").trim(),
      accessDate: now,
      provider: "firecrawl" as const,
      contentKind: "search_snippet" as const,
      fullPageRead: false as const,
    }));
}

/** Tavily primary, Firecrawl fallback. Each external request counts toward the search budget and filters irrelevant results. */
export async function webSearch(
  mode: SearchMode,
  subject: string,
  budget: Budget,
  opts: { custom?: string; maxResults?: number; fetchImpl?: Fetch; extraDomains?: string[]; entityTerms?: string[] } = {},
): Promise<{ results: SearchResult[]; cached: boolean; warnings: string[]; rejectedCount: number }> {
  const f = opts.fetchImpl ?? fetch;
  const q = buildQuery(mode, subject, opts.custom);
  const max = Math.min(opts.maxResults ?? 6, 10);
  const key = `${mode}|${q.toLowerCase()}|${max}`;
  const hit = caches.search.get(key) as SearchResult[] | undefined;
  if (hit) {
    const filtered = filterRelevantSearchResults(hit, subject, opts.extraDomains, opts.entityTerms);
    return { results: filtered.accepted, cached: true, warnings: [], rejectedCount: filtered.rejectedCount };
  }

  const warnings: string[] = [];
  const chain: ("tavily" | "firecrawl")[] = [];
  if (env.tavilyKey()) chain.push("tavily");
  if (env.firecrawlKey()) chain.push("firecrawl");
  if (!chain.length) throw new AwraError("MISSING_API_KEY", "No search provider configured (TAVILY_API_KEY or FIRECRAWL_API_KEY)");

  let last: AwraError | undefined;
  for (const p of chain) {
    if (caches.availability.get(p)) {
      warnings.push(`${p} cooling down`);
      continue;
    }
    budget.consume("search");
    if (p === "firecrawl") budget.consume("firecrawl"); // paid-capable provider: separately bounded
    try {
      const rawResults = p === "tavily" ? await tavily(q, max, mode === "recent", f, budget.signal) : await firecrawlSearch(q, max, f, budget.signal);
      caches.search.set(key, rawResults);
      const filtered = filterRelevantSearchResults(rawResults, subject, opts.extraDomains, opts.entityTerms);
      return { results: filtered.accepted, cached: false, warnings, rejectedCount: filtered.rejectedCount };
    } catch (e) {
      if (!isAwraError(e)) throw e;
      if (e.code === "CANCELLED" || e.code === "INVALID_REQUEST") throw e;
      last = e;
      warnings.push(`${p} failed: ${e.code}`);
      caches.availability.set(p, { reason: e.code }, e.opts.retryAfterMs ?? (e.code === "QUOTA_EXHAUSTED" ? 3600_000 : 60_000));
    }
  }
  throw last ?? new AwraError("PROVIDER_UNAVAILABLE", "Search providers are cooling down");
}
