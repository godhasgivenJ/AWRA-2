import { Budget } from "./budget.ts";
import { caches } from "./cache.ts";
import { AwraError, isAwraError } from "./errors.ts";
import type { ExtractedPage } from "./extract.ts";
import { parsePublicUrl, safeFetch } from "./security.ts";
import { classifyGitHubUrlKind, normalizeUrl } from "./source.ts";

export type DiscoveryMode = "product" | "company" | "competitor" | "brand" | "general";
type Cat =
  | "about"
  | "brand"
  | "products"
  | "features"
  | "pricing"
  | "services"
  | "docs"
  | "faq"
  | "blog"
  | "changelog"
  | "news"
  | "case_studies"
  | "contact"
  | "security"
  | "legal"
  | "positioning";

const PATTERNS: Record<Cat, RegExp> = {
  about: /\b(about|company|team|who-we-are|our-story|history|founders?|leadership|mission|careers?)\b/,
  brand: /\b(brand|branding|brand-guidelines|guidelines|logos?|identity|design-system|primer|press-kit|media-kit|visual-identity)\b/,
  products: /\b(products?|solutions?|platform|apps?)\b/,
  features: /\b(features?|capabilities|how-it-works|integrations?)\b/,
  pricing: /\b(pricing|plans?|prices?|cost|billing)\b/,
  services: /\b(services?|offerings?)\b/,
  docs: /\b(docs?|documentation|developers?|api|guides?|help|support)\b/,
  faq: /\b(faq|faqs|questions)\b/,
  blog: /\b(blog|insights|articles?)\b/,
  changelog: /\b(changelog|release-notes|releases|whats-new|updates)\b/,
  news: /\b(news|press|newsroom|media|announcements?)\b/,
  case_studies: /\b(case-stud(y|ies)|customers?|success-stor(y|ies)|testimonials)\b/,
  contact: /\b(contact|contact-us)\b/,
  security: /\b(security|trust|compliance)\b/,
  legal: /\b(terms|privacy|legal|tos)\b/,
  positioning: /\b(why|vs|versus|compare|comparison|alternatives?)\b/,
};
const W: Record<DiscoveryMode, Partial<Record<Cat, number>>> = {
  product: { products: 9, features: 10, pricing: 10, docs: 8, faq: 4, changelog: 5, security: 3, case_studies: 3, about: 3, legal: 1 },
  company: { about: 11, brand: 7, services: 8, news: 8, products: 6, blog: 4, case_studies: 4, contact: 5, security: 3, legal: 2, pricing: 3 },
  brand: { brand: 13, about: 11, pricing: 7, news: 7, products: 6, positioning: 6, blog: 4, docs: 3, case_studies: 2, security: 2 },
  competitor: { features: 10, pricing: 10, positioning: 9, case_studies: 6, products: 6, about: 3, docs: 3, blog: 2 },
  general: { about: 7, brand: 4, products: 6, features: 6, pricing: 6, docs: 5, news: 4, faq: 3, changelog: 3, security: 2, legal: 1 },
};
const EXCLUDE = /(\/|^)(login|log-in|signin|sign-in|signup|sign-up|register|cart|checkout|account|admin|wp-admin|wp-login|password|oauth|auth|logout|unsubscribe|search|tag|tags|author|feed|rss|cdn-cgi)(\/|$|\?)/i;
const CALENDAR = /(\/\d{4}\/\d{1,2}(\/\d{1,2})?(\/|$)|[?&](date|month|year|calendar|day)=|\/calendar|\/events\/\d{4})/i;
const PAGINATION = /([?&](page|paged|p|offset|start)=([2-9]|\d{2,})|\/page\/([2-9]|\d{2,})(\/|$))/i;
const ASSET = /\.(png|jpe?g|gif|svg|webp|ico|css|js|json|zip|mp4|mp3|woff2?|xml|txt|docx?|xlsx?|pptx?)$/i;

export type Candidate = { url: string; score: number; categories: Cat[]; source: "homepage" | "sitemap" };
export type Discovery = { candidates: Candidate[]; robotsChecked: boolean; sitemapsChecked: number; warnings: string[] };

type Rules = { disallow: string[]; allow: string[]; sitemaps: string[] };
export function parseRobots(txt: string): Rules {
  const r: Rules = { disallow: [], allow: [], sitemaps: [] };
  let applies = false; let sawAgent = false;
  for (const raw of txt.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, "").trim(); const i = line.indexOf(":"); if (i < 0) continue;
    const k = line.slice(0, i).toLowerCase(); const v = line.slice(i + 1).trim();
    if (k === "sitemap") { r.sitemaps.push(v); continue; }
    if (k === "user-agent") { if (!sawAgent) applies = false; sawAgent = true; if (v === "*" || /awra/i.test(v)) applies = true; continue; }
    sawAgent = false;
    if (!applies) continue;
    if (k === "disallow" && v) r.disallow.push(v); else if (k === "allow" && v) r.allow.push(v);
  }
  return r;
}
export function robotsAllows(rules: Rules, path: string): boolean {
  const m = (p: string) => path.startsWith(p.replace(/\*.*$/, "").replace(/\$$/, ""));
  const d = rules.disallow.filter(m).reduce((a, b) => Math.max(a, b.length), -1);
  const a = rules.allow.filter(m).reduce((x, y) => Math.max(x, y.length), -1);
  return d < 0 || a >= d;
}

export function scoreUrl(url: string, anchor: string, mode: DiscoveryMode): { score: number; cats: Cat[] } {
  const u = new URL(url); const hay = (u.pathname.toLowerCase().replace(/[_/.]/g, "-") + " " + u.hostname.split(".")[0]).replace(/-+/g, "-");
  const a = anchor.toLowerCase(); let score = 0; const cats: Cat[] = [];
  for (const c of Object.keys(PATTERNS) as Cat[]) {
    const w = W[mode][c] ?? 0; const re = PATTERNS[c];
    const inUrl = re.test(hay.replace(/-/g, " ").replace(/\s+/g, "-")) || re.test(hay.replace(/-/g, " "));
    const inText = re.test(a);
    if (w && (inUrl || inText)) { score += w * (inUrl ? 1 : 0.6) + (inUrl && inText ? 1 : 0); cats.push(c); }
  }
  const depth = u.pathname.split("/").filter(Boolean).length;
  score -= Math.max(0, depth - 2) * 1.5;
  if (/\/(blog|news|press)\/[^/]+\/[^/]+/.test(u.pathname) && depth > 2) score -= 3; // individual posts rank below hubs
  return { score, cats };
}

async function fetchText(url: string, budget: Budget, maxBytes: number) {
  try {
    const r = await safeFetch(url, { signal: budget.signal, maxBytes, timeoutMs: 8000, maxRedirects: 3, accept: ["text/plain", "text/xml", "application/xml", "application/xhtml+xml", "text/html"] });
    return r.status < 400 ? r.body.toString("utf8") : null;
  } catch (e) { if (isAwraError(e) && e.code === "CANCELLED") throw e; return null; }
}
const locs = (xml: string) => [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) => m[1].replace(/&amp;/g, "&"));

/**
 * Deterministic, non-recursive discovery from a homepage already extracted (so no extra page budget is spent),
 * robots.txt, and sitemap(s). Auxiliary fetches are hard-capped (1 robots + max 4 sitemaps) and do not use AI.
 */
export async function discoverPages(
  home: ExtractedPage,
  mode: DiscoveryMode,
  budget: Budget,
  opts: { limit?: number; scopedPathPrefix?: string } = {},
): Promise<Discovery> {
  const origin = new URL(home.url); const host = origin.hostname.replace(/^www\./, "");
  const scopePrefix = opts.scopedPathPrefix?.replace(/\/+$/, "").toLowerCase();
  const ck = `${host}|${scopePrefix ?? "*"}|${mode}`;
  const hit = caches.links.get(ck) as Discovery | undefined; if (hit) return hit;
  const warnings: string[] = [];

  // When researching a platform-hosted profile/repository (e.g. github.com/username or linkedin.com/in/user),
  // stay strictly scoped to the entity's own path prefix and do NOT crawl the hosting platform's sitemap/pricing pages.
  let rules: Rules = { disallow: [], allow: [], sitemaps: [] }; let robotsChecked = false;
  const found: { url: string; anchor: string; src: "homepage" | "sitemap" }[] = home.internalLinks.map((l) => ({ url: l.url, anchor: l.text, src: "homepage" as const }));
  let fetched = 0;

  if (!scopePrefix) {
    const robots = await fetchText(new URL("/robots.txt", origin).toString(), budget, 200_000);
    if (robots !== null) { rules = parseRobots(robots); robotsChecked = true; } else warnings.push("robots.txt unavailable; applying default crawl limits");

    const sitemapUrls = [...new Set([...rules.sitemaps, new URL("/sitemap.xml", origin).toString()])].filter((s) => { try { parsePublicUrl(s); return true; } catch { return false; } }).slice(0, 2);
    const queue = [...sitemapUrls];
    while (queue.length && fetched < 4 && budget.remainingCollectionMs() > 6_000) {
      const s = queue.shift()!; fetched++;
      const xml = await fetchText(s, budget, 2_000_000); if (!xml) continue;
      const list = locs(xml);
      if (/<sitemapindex/i.test(xml)) {
        const kids = list.filter((k) => /(page|product|pricing|docs?|main|company|post|blog)/i.test(k) || list.length <= 3).slice(0, 2);
        queue.push(...kids);
      } else for (const u of list.slice(0, 2000)) found.push({ url: u, anchor: "", src: "sitemap" });
    }
  }

  const best = new Map<string, Candidate>(); const homeNorm = normalizeUrl(home.url);
  for (const f of found) {
    let n: string; try { n = normalizeUrl(f.url); const u = new URL(n); const h = u.hostname.replace(/^www\./, ""); if (h !== host && !h.endsWith("." + host)) continue; if (!/^https?:$/.test(u.protocol)) continue; } catch { continue; }
    const u = new URL(n); const pq = u.pathname + u.search;
    if (n === homeNorm || ASSET.test(u.pathname) || /\.pdf$/i.test(u.pathname) || EXCLUDE.test(pq) || CALENDAR.test(pq) || PAGINATION.test(pq)) continue;
    if (u.search.length > 60 || [...u.searchParams.keys()].length > 2) continue;
    if (scopePrefix) {
      const lowPath = u.pathname.toLowerCase();
      if (lowPath !== scopePrefix && !lowPath.startsWith(scopePrefix + "/")) continue;
      // Ignore noisy GitHub/platform utility sub-views
      if (/\/(stargazers|watchers|forks|network|pulse|graphs|actions|issues|pulls|commits|blame|raw|archive)\b/i.test(lowPath)) continue;
      const depth = u.pathname.split("/").filter(Boolean).length;
      const score = Math.max(2, 10 - Math.max(0, depth - 2) * 2) + (/readme|project|repo|tab=repositories/i.test(pq + " " + f.anchor) ? 3 : 0);
      const cur = best.get(n); if (!cur || cur.score < score) best.set(n, { url: n, score, categories: ["about"], source: f.src });
      continue;
    }
    if (!robotsAllows(rules, u.pathname)) continue;
    // Never pull arbitrary user repositories OR sample/template repos during GitHub corporate site discovery
    if (host === "github.com" && !scopePrefix) {
      const ghKind = classifyGitHubUrlKind(u);
      if (ghKind === "user_repo_or_profile" || ghKind === "first_party_sample_repo") continue;
    }
    const { score, cats } = scoreUrl(n, f.anchor, mode); if (score <= 0) continue;
    const cur = best.get(n); if (!cur || cur.score < score) best.set(n, { url: n, score: Math.round(score * 10) / 10, categories: cats, source: f.src });
  }

  // Category-balanced ranking so generic case-studies or industry solution pages cannot monopolize the retrieval queue
  const sorted = [...best.values()].sort((a, b) => b.score - a.score || a.url.length - b.url.length);
  const limit = opts.limit ?? 20;
  const catCounts = new Map<string, number>();
  const diverse: Candidate[] = [];
  const overflow: Candidate[] = [];
  for (const cand of sorted) {
    const primaryCat = cand.categories[0] ?? "other";
    const cap = primaryCat === "case_studies" || primaryCat === "blog" ? 2 : primaryCat === "products" ? 3 : 4;
    const curCount = catCounts.get(primaryCat) ?? 0;
    if (curCount < cap) {
      catCounts.set(primaryCat, curCount + 1);
      diverse.push(cand);
    } else {
      overflow.push(cand);
    }
  }
  const candidates = [...diverse, ...overflow].slice(0, limit);
  const d: Discovery = { candidates, robotsChecked, sitemapsChecked: fetched, warnings };
  caches.links.set(ck, d);
  return d;
}
void AwraError;
