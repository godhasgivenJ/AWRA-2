import { createHash } from "node:crypto";
import type { SearchResult } from "./search.ts";

export type SourceType = "official_website" | "official_documentation" | "news_article" | "independent_review" | "community_discussion" | "public_pdf" | "other_public";
export type Completeness = "full_page" | "partial_page" | "search_snippet_only";
export type ExtractionMethod = "fetch_cheerio" | "jina_reader" | "firecrawl" | "pdf_text" | "search_snippet";
export type ExtractionStatus = "ok" | "partial" | "failed";

export type ResearchSource = {
  id: string; title: string; url: string; canonicalUrl: string; domain: string;
  type: SourceType; origin: "user_provided" | "site_discovery" | "web_search" | "pdf_link";
  publishedDate?: string; // only when found in the source; never invented
  accessDate: string; text: string; excerpts: Evidence[];
  extractionMethod: ExtractionMethod; extractionStatus: ExtractionStatus; completeness: Completeness;
  contentHash?: string;
};
/** Every extracted fact keeps its provenance. Claims are source-reported until verified downstream. */
export type Evidence = { sourceId: string; url: string; excerpt: string; kind: "figure" | "price" | "date" | "term"; completeness: Completeness; basis: "source_reported" };

const TRACKING = /^(utm_.*|fbclid|gclid|dclid|msclkid|mc_.*|_hsenc|_hsmi|ref|ref_src|igshid|yclid|cid|trk|source)$/i;

export function normalizeUrl(raw: string): string {
  const u = new URL(raw);
  u.hash = ""; u.username = ""; u.password = "";
  u.hostname = u.hostname.toLowerCase().replace(/^www\./, "");
  for (const k of [...u.searchParams.keys()]) if (TRACKING.test(k)) u.searchParams.delete(k);
  u.searchParams.sort();
  if (u.pathname.length > 1) u.pathname = u.pathname.replace(/\/+$/, "") || "/";
  return u.toString();
}
export const sourceId = (url: string) => "src_" + createHash("sha1").update(normalizeUrl(url)).digest("hex").slice(0, 12);
export const hashText = (t: string) => createHash("sha1").update(t.replace(/\s+/g, " ").trim().toLowerCase()).digest("hex");

const NEWS = /(techcrunch|reuters|bloomberg|theverge|wsj|ft|forbes|cnbc|nytimes|venturebeat|wired|businessinsider|zdnet|bbc|axios)\./;
const REVIEW = /(g2|capterra|trustpilot|trustradius|getapp|softwareadvice|producthunt)\./;
const COMMUNITY = /(reddit|news\.ycombinator|stackoverflow|quora|discord|medium)\./;

export function classifySource(url: string, officialDomain?: string, isPdf = false): SourceType {
  const u = new URL(url); const h = u.hostname.replace(/^www\./, "");
  if (isPdf || u.pathname.toLowerCase().endsWith(".pdf")) return "public_pdf";
  const official = officialDomain && (h === officialDomain || h.endsWith("." + officialDomain));
  if (official) return /^(docs|developer|developers|help|support)\./.test(h) || /\/(docs?|documentation|help|api|developers?)(\/|$)/.test(u.pathname) ? "official_documentation" : "official_website";
  if (NEWS.test(h) || /\/news\//.test(u.pathname)) return "news_article";
  if (REVIEW.test(h)) return "independent_review";
  if (COMMUNITY.test(h)) return "community_discussion";
  return "other_public";
}

export function snippetSource(r: SearchResult, officialDomain?: string): ResearchSource {
  return {
    id: sourceId(r.url), title: r.title, url: r.url, canonicalUrl: normalizeUrl(r.url), domain: r.domain,
    type: classifySource(r.url, officialDomain), origin: "web_search", publishedDate: r.publishedDate,
    accessDate: r.accessDate, text: r.snippet, excerpts: [], extractionMethod: "search_snippet",
    extractionStatus: "partial", completeness: "search_snippet_only", contentHash: hashText(r.snippet),
  };
}

const RANK: Record<Completeness, number> = { search_snippet_only: 0, partial_page: 1, full_page: 2 };

/** Dedupes by normalized URL and identical content; a fuller read replaces a snippet. */
export class SourceStore {
  private byId = new Map<string, ResearchSource>();
  private byHash = new Map<string, string>();
  add(s: ResearchSource): ResearchSource {
    const dupId = this.byHash.get(s.contentHash ?? "");
    const id = this.byId.has(s.id) ? s.id : dupId && s.completeness !== "search_snippet_only" && this.byId.get(dupId)?.completeness !== "search_snippet_only" ? dupId : s.id;
    const cur = this.byId.get(id);
    if (!cur || RANK[s.completeness] > RANK[cur.completeness]) {
      this.byId.set(id, id === s.id ? s : { ...s, id });
      if (s.contentHash && s.completeness !== "search_snippet_only") this.byHash.set(s.contentHash, id);
    }
    return this.byId.get(id)!;
  }
  all() { return [...this.byId.values()]; }
  drop(id: string) { this.byId.delete(id); }
}

const FIG = /(?:US\$|\$|€|£|₹|\b(?:USD|EUR|GBP|INR)\s?)\d[\d,]*(?:\.\d+)?(?:\s?(?:[kKmMbB]|million|billion))?/;
const DATE = /\b(?:(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.? \d{1,2},? \d{4}|\d{4}-\d{2}-\d{2}|(?:19|20)\d{2})\b/;

/** Deterministic evidence collection: sentences with figures, prices, dates, or query terms. */
export function collectEvidence(s: ResearchSource, terms: string[] = [], max = 12): Evidence[] {
  const sentences = s.text.split(/(?<=[.!?])\s+|\n+/).map((x) => x.trim()).filter((x) => x.length > 25 && x.length < 400);
  const out: Evidence[] = []; const seen = new Set<string>();
  for (const x of sentences) {
    const kind = /(?:US\$|\$|€|£|₹|USD|EUR|GBP|INR)/.test(x) && FIG.test(x) ? "price"
      : /\b\d[\d,.]*\s?(%|users|customers|employees|million|billion)\b/i.test(x) ? "figure"
      : DATE.test(x) ? "date"
      : terms.some((t) => t && x.toLowerCase().includes(t.toLowerCase())) ? "term" : null;
    if (!kind || seen.has(x)) continue;
    seen.add(x);
    out.push({ sourceId: s.id, url: s.url, excerpt: x, kind, completeness: s.completeness, basis: "source_reported" });
    if (out.length >= max) break;
  }
  return out;
}
