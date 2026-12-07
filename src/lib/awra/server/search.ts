import { resolveEntityInfo } from "../modes.ts";
import type { TargetEntity } from "../schema.ts";
import { Budget } from "./budget.ts";
import { caches } from "./cache.ts";
import { env } from "./env.ts";
import { AwraError, isAwraError } from "./errors.ts";
import { classifySourceOwnership, detectInvalidContent, isNonTargetLocaleUrl, normalizeUrl } from "./source.ts";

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
const REPUTABLE_INDEPENDENT = /(techcrunch|reuters|bloomberg|theverge|wsj|ft\.com|forbes|cnbc|nytimes|wired|arstechnica|venturebeat|g2\.com|capterra|trustradius|gartner|forrester|wikipedia\.org|github\.com|linkedin\.com|dev\.to|medium\.com|npmjs\.com|pypi\.org)/i;
const PLATFORM_CORP_NOISE = /\b(pricing|plans?\s+and\s+pricing|enterprise\s+pricing|valuation|annual\s+revenue|business\s+model|quarterly\s+earnings|stock\s+price|ipo|market\s+cap|how\s+github\s+makes\s+money|how\s+linkedin\s+makes\s+money|how\s+youtube\s+makes\s+money)\b/i;

function matchesScopedPlatformUrl(resultUrl: string, entity: TargetEntity): boolean {
  if (!entity.isPlatformHosted || !entity.scopedPathPrefix) return false;
  try {
    const u = new URL(resultUrl);
    const dom = u.hostname.toLowerCase().replace(/^www\./, "");
    if (dom !== entity.domain && !dom.endsWith("." + entity.domain)) return false;
    const path = u.pathname.toLowerCase();
    const prefix = entity.scopedPathPrefix.toLowerCase().replace(/\/+$/, "");
    return path === prefix || path.startsWith(prefix + "/");
  } catch {
    return false;
  }
}

/**
 * Deterministic, entity-aware relevance scorer.
 * - Anchors results strictly to the actual target subject (person, repo, company, product), NEVER the hosting platform.
 * - Rejects platform-corporate articles (e.g. GitHub pricing/valuation when researching github.com/username).
 * - Rejects SEO/GEO filler and unrelated individuals matching only a single common first name.
 */
export function scoreSearchResultRelevance(
  r: Pick<SearchResult, "title" | "url" | "domain" | "snippet">,
  targetDomains: string[],
  entityTerms: string[],
  targetEntities: TargetEntity[] = [],
): number {
  const dom = r.domain.toLowerCase();
  const hay = `${r.title} ${r.snippet}`.toLowerCase();
  const titleLow = r.title.toLowerCase();
  const urlLow = r.url.toLowerCase();

  if (!dom || LOW_VALUE_DOMAINS.test(urlLow)) return -5;

  // Strongly penalize non-English localized duplicates (e.g. es.fandom.com, /de/, ?uselang=fr) so canonical English sources win
  if (isNonTargetLocaleUrl(r.url)) return -6;

  // Reject dead/error/404 pages even in search results
  const validity = detectInvalidContent({ title: r.title, text: r.snippet, url: r.url, completeness: "search_snippet_only" });
  if (validity.invalid) return -10;

  const platformEntities = targetEntities.filter((e) => e.isPlatformHosted);
  const nonPlatformDomains = targetEntities.length
    ? targetEntities.filter((e) => !e.isPlatformHosted).map((e) => e.domain)
    : targetDomains;

  // Classify ownership, document purpose & authority first so:
  // 1) arbitrary user repos AND first-party sample/skill/template repos NEVER enter as corporate strategy evidence
  // 2) suspicious parasite-SEO subdomains are rejected before consuming extraction budget!
  const cls = classifySourceOwnership(r.url, targetEntities, {
    officialDomainFallback: nonPlatformDomains[0],
    title: r.title,
    snippet: r.snippet,
  });
  if (cls.ownership === "USER_GENERATED_REPOSITORY" || cls.documentPurpose === "sample_or_template_repo") {
    return -9;
  }
  if (cls.authorityTier === "suspicious") {
    return -8;
  }

  // 1. Confirmed Target Official / Official Docs / Scoped Platform Entity
  const isScopedOfficial = platformEntities.some((e) => matchesScopedPlatformUrl(r.url, e));
  if (cls.ownership === "TARGET_OFFICIAL" || cls.ownership === "OFFICIAL_DOCUMENTATION" || isScopedOfficial) {
    // Boost brand guidelines, about, history, pricing, docs pages
    const highValueBonus = /\b(brand|guidelines|logo|typography|color|about|history|pricing|docs|overview)\b/i.test(`${r.url} ${r.title}`) ? 2 : 0;
    return 12 + highValueBonus;
  }

  const excludedPlatformTerms = new Set(platformEntities.flatMap((e) => e.excludedPlatformTerms));
  const isKnownAlias = entityTerms.some(
    (t) => t.includes(".") && t !== "github.com" && !excludedPlatformTerms.has(t) && (dom === t || dom.endsWith("." + t)),
  );
  if (isKnownAlias) return 11;

  // Reject unrelated "how to get your brand mentioned/ranked in X" SEO articles
  if (UNRELATED_BRAND_SEO_NOISE.test(r.title) || UNRELATED_BRAND_SEO_NOISE.test(r.snippet)) {
    return -6;
  }

  // Build strict subject terms (excluding hosting platform names like "github", "linkedin")
  const normalizedTerms = entityTerms
    .map((t) => t.toLowerCase().trim())
    .filter((t) => t.length >= 2 && !excludedPlatformTerms.has(t));

  // For platform-hosted entities (e.g. github.com/godhasgivenJ, linkedin.com/in/jonathan-rony),
  // require actual subject/handle match — NEVER accept generic GitHub/LinkedIn platform articles!
  const isOnHostingPlatform = platformEntities.some((e) => dom === e.domain || dom.endsWith("." + e.domain));
  const matchTerm = (text: string, term: string) => {
    if (term.includes(" ")) return text.includes(term);
    if (term.length <= 4) return new RegExp(`\\b${term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(text);
    return text.includes(term);
  };

  const inTitle = normalizedTerms.some((t) => matchTerm(titleLow, t));
  const inUrl = normalizedTerms.some(
    (t) => urlLow.includes(t.replace(/\s+/g, "-")) || urlLow.includes(t.replace(/\s+/g, "")) || urlLow.includes(t),
  );
  const inSnippet = normalizedTerms.some((t) => matchTerm(hay, t));

  if (platformEntities.length > 0 && !inTitle && !inUrl && !inSnippet) {
    return -8;
  }
  if (platformEntities.length > 0 && (isOnHostingPlatform || PLATFORM_CORP_NOISE.test(hay))) {
    const hasHandleOrFullName = platformEntities.some((e) => {
      const h = e.handle?.toLowerCase();
      const n = e.name.toLowerCase();
      return (h && (titleLow.includes(h) || urlLow.includes(h) || hay.includes(h))) ||
        (n.length >= 3 && (titleLow.includes(n) || hay.includes(n)));
    });
    if (!hasHandleOrFullName) return -8;
  }

  if (!inTitle && !inUrl && !inSnippet) return -3;

  let score = 0;
  if (inTitle) score += 4;
  if (inUrl) score += 3;
  if (inSnippet) score += 2;
  if (cls.ownership === "PARENT_COMPANY_OFFICIAL" && (inTitle || inSnippet)) score += 4;
  if (cls.ownership === "THIRD_PARTY_REPORTING" || cls.ownership === "THIRD_PARTY_ANALYSIS") score += 2;
  if (cls.ownership === "CUSTOMER_REVIEW") score += 2;
  if (cls.authorityTier === "high") score += 2.5;
  else if (cls.authorityTier === "low") {
    score -= 5.5;
    if (/\b(swot\s+analysis|business\s+model\s+canvas|pestle\s+analysis|porter'?s\s+five\s+forces)\b/i.test(r.title)) {
      score -= 1.5;
    }
  }
  if (REPUTABLE_INDEPENDENT.test(dom)) score += 1.5;

  // Penalize generic prompt/tutorial listicles that aren't analyzing the entity itself
  if (/\b(cheat\s*sheet|top\s+\d+\s+prompts|prompt\s+engineering\s+guide|tutorial\s+for\s+beginners)\b/i.test(r.title)) {
    score -= 4;
  }
  // Penalize corporate platform pricing/revenue articles when researching a personal profile
  const isPersonalOnly =
    platformEntities.length > 0 &&
    targetEntities.every((e) => ["person_profile", "person_or_org_profile", "creator_profile", "author_profile"].includes(e.kind));
  if (isPersonalOnly && PLATFORM_CORP_NOISE.test(titleLow)) {
    score -= 6;
  }

  return score;
}

export function filterRelevantSearchResults(
  results: SearchResult[],
  subjectOrDomain: string,
  extraDomains: string[] = [],
  extraEntityTerms: string[] = [],
  targetEntities?: TargetEntity[],
): { accepted: SearchResult[]; rejectedCount: number } {
  const entities = targetEntities && targetEntities.length > 0 ? targetEntities : [resolveEntityInfo(subjectOrDomain)];
  const excluded = new Set(entities.flatMap((e) => e.excludedPlatformTerms));
  const domains = [
    ...new Set([
      ...entities.filter((e) => !e.isPlatformHosted).map((e) => e.domain),
      ...extraDomains.map((d) => d.toLowerCase().replace(/^www\./, "")),
    ]),
  ].filter((d) => d.includes(".") && !excluded.has(d));

  const terms = [
    ...new Set([
      ...entities.flatMap((e) => e.terms),
      ...extraEntityTerms.map((t) => t.toLowerCase()),
      ...(entities.every((e) => !e.isPlatformHosted) ? [subjectOrDomain.toLowerCase()] : []),
    ]),
  ].filter((t) => t.length >= 2 && !excluded.has(t));

  const accepted: SearchResult[] = [];
  let rejectedCount = 0;
  const seenUrl = new Set<string>();
  for (const r of results) {
    let key: string;
    try {
      key = normalizeUrl(r.url).toLowerCase();
    } catch {
      key = r.url.toLowerCase().replace(/\/+$/, "");
    }
    if (seenUrl.has(key)) {
      rejectedCount++;
      continue;
    }
    const rel = scoreSearchResultRelevance(r, domains, terms, entities);
    if (rel <= 0) {
      rejectedCount++;
      continue;
    }
    seenUrl.add(key);
    accepted.push({ ...r, relevanceScore: rel });
  }
  accepted.sort((a, b) => (b.relevanceScore ?? 0) - (a.relevanceScore ?? 0) || (b.score ?? 0) - (a.score ?? 0));
  return { accepted, rejectedCount };
}

async function post(f: Fetch, url: string, key: string, body: unknown, provider: string, signal: AbortSignal, timeoutMs = 12_000) {
  const t = AbortSignal.timeout(timeoutMs);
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

async function tavily(q: string, max: number, news: boolean, f: Fetch, signal: AbortSignal, timeoutMs: number): Promise<SearchResult[]> {
  const j = await post(
    f,
    "https://api.tavily.com/search",
    env.tavilyKey(),
    { query: q, search_depth: "basic", max_results: max, include_answer: false, include_raw_content: false, ...(news ? { topic: "news" } : {}) },
    "tavily",
    signal,
    timeoutMs,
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

async function firecrawlSearch(q: string, max: number, f: Fetch, signal: AbortSignal, timeoutMs: number): Promise<SearchResult[]> {
  const j = await post(f, "https://api.firecrawl.dev/v2/search", env.firecrawlKey(), { query: q, limit: max }, "firecrawl", signal, timeoutMs);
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
  opts: {
    custom?: string;
    maxResults?: number;
    fetchImpl?: Fetch;
    extraDomains?: string[];
    entityTerms?: string[];
    targetEntities?: TargetEntity[];
  } = {},
): Promise<{ results: SearchResult[]; cached: boolean; warnings: string[]; rejectedCount: number }> {
  const f = opts.fetchImpl ?? fetch;
  const q = buildQuery(mode, subject, opts.custom);
  const max = Math.min(opts.maxResults ?? 6, 10);
  const key = `${mode}|${q.toLowerCase()}|${max}`;
  const hit = caches.search.get(key) as SearchResult[] | undefined;
  if (hit) {
    budget.recordCachedSearch();
    const filtered = filterRelevantSearchResults(hit, subject, opts.extraDomains, opts.entityTerms, opts.targetEntities);
    return { results: filtered.accepted, cached: true, warnings: [], rejectedCount: filtered.rejectedCount };
  }

  const warnings: string[] = [];
  const chain: ("tavily" | "firecrawl")[] = [];
  if (env.tavilyKey()) chain.push("tavily");
  if (env.firecrawlKey()) chain.push("firecrawl");
  if (!chain.length) throw new AwraError("MISSING_API_KEY", "No search provider configured (TAVILY_API_KEY or FIRECRAWL_API_KEY)");

  let last: AwraError | undefined;
  const timeoutMs = budget.boundedTimeout(12_000, { phase: "collection", minMs: 4_000 });
  for (const p of chain) {
    if (caches.availability.get(p)) {
      warnings.push(`${p} cooling down`);
      continue;
    }
    budget.consume("search");
    if (p === "tavily") budget.researchProviders.tavilySearches++;
    if (p === "firecrawl") {
      budget.consume("firecrawl"); // paid-capable provider: separately bounded
      budget.researchProviders.firecrawlSearches++;
    }
    try {
      const rawResults =
        p === "tavily"
          ? await tavily(q, max, mode === "recent", f, budget.signal, timeoutMs)
          : await firecrawlSearch(q, max, f, budget.signal, timeoutMs);
      caches.search.set(key, rawResults);
      const filtered = filterRelevantSearchResults(rawResults, subject, opts.extraDomains, opts.entityTerms, opts.targetEntities);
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
