import * as cheerio from "cheerio";
import type { TargetEntity } from "../schema.ts";
import { Budget } from "./budget.ts";
import { caches } from "./cache.ts";
import { env } from "./env.ts";
import { AwraError, isAwraError } from "./errors.ts";
import { assertPublicUrl, parsePublicUrl, safeFetch } from "./security.ts";
import {
  classifySourceOwnership,
  collectEvidence,
  detectInvalidContent,
  hashText,
  normalizeUrl,
  sourceId,
  type ExtractionMethod,
  type ResearchSource,
} from "./source.ts";

type Fetch = typeof fetch;
export type Link = { url: string; text: string };
export type PriceHint = { amount: string; context: string };
export type ExtractedPage = {
  url: string; canonicalUrl: string; title: string; h1?: string; description?: string; meta: Record<string, string>;
  text: string; headings: { level: number; text: string }[]; paragraphs: string[]; lists: string[];
  tables: string[][][]; internalLinks: Link[]; externalLinks: Link[]; documentLinks: Link[];
  pricing: PriceHint[]; techHints: string[]; entityOrg?: string; entityName?: string; profileName?: string; profileBio?: string;
  publishedDate?: string; modifiedDate?: string;
  method: ExtractionMethod; fetchedAt: string; truncated: boolean;
  cachedReuse?: boolean;
  invalidReason?: string;
};

const MAX_TEXT = 40_000;
const PRICE = /(?:US\$|\$|€|£|₹|\b(?:USD|EUR|GBP|INR)\s?)\d[\d,]*(?:\.\d+)?(?:\s?\/\s?\w+|\s?per\s\w+(?:\s\w+)?)?/g;
const REMOVE = "script,style,noscript,svg,iframe,template,form,nav,footer,aside,[role=navigation],[role=banner],[role=contentinfo],[aria-hidden=true],[hidden]";
const BANNER = "[id*=cookie i],[class*=cookie i],[id*=consent i],[class*=consent i],[class*=gdpr i],[id*=gdpr i],[aria-label*=cookie i],[class*=newsletter i],[id*=modal i],[class*=account-drawer i],[class*=user-menu i],[class*=login-modal i],[class*=auth-modal i]";
const UI_NOISE_LINE = /^(?:skip to (?:main )?content|accept (?:all )?cookies|reject (?:all|non-essential)|manage (?:cookies|preferences)|cookie (?:settings|policy)|log\s?in|sign\s?in|sign\s?up(?: for free)?|get started(?: for free)?|start free trial|book a demo|contact sales|toggle (?:menu|theme|navigation)|all rights reserved\.?|disable on-wiki scripts and stylesheets\.?|new to [^?]{1,40}\?\s*unlock more settings:?|create your free account or log\s?in\b.*|sign\s?in or create (?:a free )?account\b.*|don't have an account\?|already have an account\?|unlock more settings:?)$/i;
const BOT = /(captcha|verify you are (a )?human|just a moment|enable javascript and cookies|access denied)/i;

const clean = (s: string) => s.replace(/\s+/g, " ").trim();
const abs = (href: string | undefined, base: string) => { try { const u = new URL(href ?? "", base); return /^https?:$/.test(u.protocol) ? normalizeUrl(u.toString()) : null; } catch { return null; } };

/** Pure HTML → structured page. Treats content strictly as data. */
const TECH: [RegExp, string][] = [
  [/\/_next\/static|__next_data__/i, "Next.js"], [/wp-content|wp-includes/i, "WordPress"], [/cdn\.shopify\.com|shopify\.theme/i, "Shopify"],
  [/data-wf-site|webflow\.js/i, "Webflow"], [/squarespace\.com|static1\.squarespace/i, "Squarespace"], [/_nuxt\//i, "Nuxt"],
  [/googletagmanager\.com/i, "Google Tag Manager"], [/google-analytics\.com|gtag\/js/i, "Google Analytics"], [/js\.hs-scripts\.com|hubspot/i, "HubSpot"],
  [/widget\.intercom\.io/i, "Intercom"], [/js\.stripe\.com/i, "Stripe.js"], [/cdn\.segment\.com/i, "Segment"], [/cloudflare/i, "Cloudflare (reference in markup)"],
  [/react/i, ""], 
];
function techHintsOf(html: string, generator?: string): string[] {
  const out = new Set<string>(); if (generator) out.add(`meta generator: ${generator}`.slice(0, 80));
  for (const [re, name] of TECH) if (name && re.test(html)) out.add(name);
  return [...out];
}

export function extractHtml(html: string, pageUrl: string, method: ExtractionMethod = "fetch_cheerio"): ExtractedPage {
  const $ = cheerio.load(html);
  const rawHtmlHead = html.slice(0, 400_000);
  const meta: Record<string, string> = {};
  $("meta").each((_, el) => {
    const k = $(el).attr("property") ?? $(el).attr("name"); const v = $(el).attr("content");
    if (k && v && Object.keys(meta).length < 40) meta[k.toLowerCase()] = clean(v).slice(0, 500);
  });
  const jsonld: Record<string, unknown>[] = [];
  $('script[type="application/ld+json"]').each((_, el) => {
    try { const j = JSON.parse($(el).text()); (Array.isArray(j) ? j : [j]).forEach((x) => jsonld.push(x)); } catch { /* ignore */ }
  });
  const ld = (k: string) => jsonld.map((x) => x?.[k]).find((v) => typeof v === "string") as string | undefined;
  const ldNestedName = (k: string) => {
    for (const x of jsonld) {
      const v = x?.[k];
      if (v && typeof v === "object" && typeof (v as { name?: unknown }).name === "string") {
        return clean((v as { name: string }).name).slice(0, 80);
      }
    }
    return undefined;
  };
  const orgLd = jsonld.find((x) => /organization|corporation/i.test(String(x?.["@type"] ?? "")));
  const personLd = jsonld.find((x) => /person|profilepage/i.test(String(x?.["@type"] ?? "")));
  const entityOrg = (typeof orgLd?.name === "string" ? clean(orgLd.name).slice(0, 80) : undefined) ?? ldNestedName("publisher") ?? ldNestedName("author") ?? meta["application-name"];
  const entityName = meta["og:site_name"] ?? (typeof jsonld.find((x) => /website|softwareapplication|product/i.test(String(x?.["@type"] ?? "")))?.name === "string"
    ? clean(String(jsonld.find((x) => /website|softwareapplication|product/i.test(String(x?.["@type"] ?? "")))!.name)).slice(0, 80)
    : undefined);
  const rawH1 = clean($("h1").first().text()).slice(0, 200) || undefined;
  const ghFullName = clean($(".vcard-fullname, [itemprop=name]").first().text()).slice(0, 100);
  const personNameLd = typeof personLd?.name === "string"
    ? clean(personLd.name).slice(0, 100)
    : personLd?.mainEntity && typeof personLd.mainEntity === "object" && typeof (personLd.mainEntity as { name?: unknown }).name === "string"
      ? clean((personLd.mainEntity as { name: string }).name).slice(0, 100)
      : undefined;
  const profileName = (ghFullName || personNameLd || meta["profile:username"] || undefined);
  const profileBio =
    clean($(".user-profile-bio, [data-bio-text], .p-note").first().text()).slice(0, 260) ||
    (typeof personLd?.description === "string" ? clean(personLd.description).slice(0, 260) : undefined) ||
    undefined;
  const validDate = (d?: string) => (d && !Number.isNaN(Date.parse(d)) ? d : undefined);
  const publishedDate = validDate(meta["article:published_time"] ?? ld("datePublished") ?? $("time[datetime]").first().attr("datetime"));
  const modifiedDate = validDate(meta["article:modified_time"] ?? meta["og:updated_time"] ?? ld("dateModified"));

  const canonRaw = abs($('link[rel="canonical"]').attr("href"), pageUrl);
  const canonicalUrl = canonRaw ?? normalizeUrl(pageUrl);
  const title = clean($("title").first().text() || meta["og:title"] || $("h1").first().text()).slice(0, 300);

  // Collect links before stripping navigation (nav links are valuable for discovery).
  const host = new URL(pageUrl).hostname.replace(/^www\./, "");
  const internal = new Map<string, Link>(); const external = new Map<string, Link>(); const docs = new Map<string, Link>();
  $("a[href]").each((_, el) => {
    const u = abs($(el).attr("href"), pageUrl); if (!u) return;
    const text = clean($(el).text()).slice(0, 120);
    const h = new URL(u).hostname;
    if (/\.pdf$/i.test(new URL(u).pathname)) { if (!docs.has(u) && docs.size < 30) docs.set(u, { url: u, text }); return; }
    const m = h === host || h.endsWith("." + host) ? internal : external;
    if (!m.has(u) && m.size < 300) m.set(u, { url: u, text });
  });

  $(REMOVE).remove();
  $(BANNER).not("html,body,main,article").remove();
  const root = ["main", "article", "[role=main]"].map((s) => $(s).first()).find((e) => e.length && clean(e.text()).length > 200) ?? $("body");

  const headings: ExtractedPage["headings"] = []; const paragraphs: string[] = []; const lists: string[] = [];
  const lines: string[] = []; const seen = new Set<string>();
  root.find("h1,h2,h3,h4,p,li").each((_, el) => {
    const t = clean($(el).text()); const tag = el.tagName.toLowerCase();
    if (!t || UI_NOISE_LINE.test(t) || seen.has(t.toLowerCase())) return;
    if (tag[0] === "h") { seen.add(t.toLowerCase()); headings.push({ level: Number(tag[1]), text: t.slice(0, 200) }); lines.push("#".repeat(Number(tag[1])) + " " + t); }
    else if (tag === "p" && (t.length >= 12 || PRICE.test(t))) { PRICE.lastIndex = 0; seen.add(t.toLowerCase()); paragraphs.push(t); lines.push(t); }
    else if (tag === "li" && (t.length >= 6 || PRICE.test(t)) && t.length <= 400 && !$(el).find("p,li").length) { PRICE.lastIndex = 0; seen.add(t.toLowerCase()); lists.push(t); lines.push("- " + t); }
  });
  const tables: string[][][] = [];
  root.find("table").slice(0, 3).each((_, tb) => {
    const rows = $(tb).find("tr").slice(0, 25).map((__, tr) => [$(tr).find("th,td").map((___, c) => clean($(c).text()).slice(0, 120)).get()]).get() as string[][];
    if (rows.length > 1) tables.push(rows);
  });
  for (const t of tables) lines.push(...t.map((r) => "[table] " + r.join(" | ")));
  let text = lines.join("\n"); let truncated = false;
  if (text.length > MAX_TEXT) { text = text.slice(0, MAX_TEXT); truncated = true; }

  const pricing: PriceHint[] = []; const pseen = new Set<string>();
  for (const l of [...paragraphs, ...lists, ...headings.map((h) => h.text)]) {
    for (const m of l.matchAll(PRICE)) {
      const k = m[0] + l.slice(0, 40); if (pseen.has(k) || pricing.length >= 25) continue;
      pseen.add(k); pricing.push({ amount: m[0].trim(), context: l.slice(0, 200) });
    }
  }
  return { url: pageUrl, canonicalUrl, title, h1: rawH1, description: meta["description"] ?? meta["og:description"], meta, text, headings, paragraphs: paragraphs.slice(0, 200),
    lists: lists.slice(0, 200), tables, internalLinks: [...internal.values()], externalLinks: [...external.values()].slice(0, 100),
    documentLinks: [...docs.values()], pricing, techHints: techHintsOf(rawHtmlHead, meta["generator"]), entityOrg, entityName, profileName, profileBio, publishedDate, modifiedDate, method, fetchedAt: new Date().toISOString(), truncated };
}

function markdownToPage(md: string, url: string, title: string | undefined, method: ExtractionMethod): ExtractedPage {
  const rawText = md.slice(0, MAX_TEXT);
  const host = new URL(url).hostname.replace(/^www\./, "");
  const internal = new Map<string, Link>();
  const external = new Map<string, Link>();
  const docs = new Map<string, Link>();
  for (const m of rawText.matchAll(/\[([^\]\n]{1,120})\]\((https?:\/\/[^\s)]+)\)/g)) {
    const u = abs(m[2], url);
    if (!u) continue;
    const label = clean(m[1]);
    const h = new URL(u).hostname;
    if (/\.pdf$/i.test(new URL(u).pathname)) { if (!docs.has(u) && docs.size < 30) docs.set(u, { url: u, text: label }); continue; }
    const map = h === host || h.endsWith("." + host) ? internal : external;
    if (!map.has(u) && map.size < 300) map.set(u, { url: u, text: label });
  }
  const stripMdDecor = (line: string) =>
    clean(line.replace(/^\s*(?:#{1,6}\s+|[-*•]\s+)/, "").replace(/\*{1,2}([^*]+)\*{1,2}/g, "$1"));
  const text = rawText
    .split("\n")
    .filter((line) => {
      const stripped = stripMdDecor(line);
      return !stripped || !UI_NOISE_LINE.test(stripped);
    })
    .join("\n");
  const paragraphs = text
    .split(/\n{2,}/)
    .map(clean)
    .filter((p) => p.length >= 12 && !UI_NOISE_LINE.test(stripMdDecor(p)));
  const pricing: PriceHint[] = [];
  const pseen = new Set<string>();
  for (const l of paragraphs) {
    for (const m of l.matchAll(PRICE)) {
      const k = m[0] + l.slice(0, 40);
      if (pseen.has(k) || pricing.length >= 25) continue;
      pseen.add(k);
      pricing.push({ amount: m[0].trim(), context: l.slice(0, 200) });
    }
  }
  const parsedTitle = title || clean(md.match(/^Title:\s*(.+)$/m)?.[1] ?? md.match(/^#\s+(.+)$/m)?.[1] ?? "");
  return { url, canonicalUrl: normalizeUrl(url), title: parsedTitle.slice(0, 300), meta: {}, text, headings: [],
    paragraphs: paragraphs.slice(0, 200), lists: [], tables: [], internalLinks: [...internal.values()], externalLinks: [...external.values()].slice(0, 100),
    documentLinks: [...docs.values()], pricing, techHints: [], method, fetchedAt: new Date().toISOString(), truncated: md.length > MAX_TEXT };
}

async function jina(url: string, f: Fetch, signal: AbortSignal, timeoutMs: number): Promise<ExtractedPage> {
  const t = AbortSignal.timeout(timeoutMs);
  let res: Response;
  try {
    res = await f("https://r.jina.ai/" + url, {
      signal: AbortSignal.any([signal, t]),
      headers: { accept: "text/plain", ...(env.jinaKey() ? { authorization: `Bearer ${env.jinaKey()}` } : {}) },
    });
  } catch {
    if (signal.aborted) throw new AwraError("CANCELLED", "Research cancelled");
    throw new AwraError(t.aborted ? "TIMEOUT" : "EXTRACTION_FAILED", t.aborted ? "Jina Reader timed out" : "Jina Reader request failed", { provider: "jina" });
  }
  if (!res.ok) throw new AwraError(res.status === 429 ? "RATE_LIMITED" : "EXTRACTION_FAILED", `Jina Reader failed (${res.status})`, { provider: "jina" });
  return markdownToPage((await res.text()).slice(0, 200_000), url, undefined, "jina_reader");
}

async function firecrawl(url: string, f: Fetch, signal: AbortSignal, timeoutMs: number): Promise<ExtractedPage> {
  const t = AbortSignal.timeout(timeoutMs);
  let res: Response;
  try {
    res = await f("https://api.firecrawl.dev/v2/scrape", {
      method: "POST",
      signal: AbortSignal.any([signal, t]),
      headers: { "content-type": "application/json", authorization: `Bearer ${env.firecrawlKey()}` },
      body: JSON.stringify({ url, formats: ["markdown"], onlyMainContent: true }),
    });
  } catch {
    if (signal.aborted) throw new AwraError("CANCELLED", "Research cancelled");
    throw new AwraError(t.aborted ? "TIMEOUT" : "EXTRACTION_FAILED", t.aborted ? "Firecrawl timed out" : "Firecrawl request failed", { provider: "firecrawl" });
  }
  if (!res.ok) throw new AwraError(res.status === 429 ? "RATE_LIMITED" : res.status === 402 ? "QUOTA_EXHAUSTED" : "EXTRACTION_FAILED", `Firecrawl failed (${res.status})`, { provider: "firecrawl" });
  const j = await res.json();
  const md = j?.data?.markdown; if (typeof md !== "string" || !md) throw new AwraError("EXTRACTION_FAILED", "Firecrawl returned no content", { provider: "firecrawl" });
  return markdownToPage(md, url, j.data.metadata?.title, "firecrawl");
}

const NO_FALLBACK = new Set([401, 402, 403, 407, 451]);

/** Fetch+Cheerio (10s) → Jina Reader (12s) → Firecrawl (18s), each independently bounded so one slow site never cancels sibling tasks. */
export async function extractPage(rawUrl: string, budget: Budget, opts: { fetchImpl?: Fetch; allowExternal?: boolean } = {}): Promise<ExtractedPage> {
  const f = opts.fetchImpl ?? fetch;
  const url = parsePublicUrl(rawUrl).toString();
  const key = normalizeUrl(url);
  const hit = caches.extraction.get(key) as ExtractedPage | undefined;
  if (hit) {
    budget.recordCachedPage();
    return { ...hit, cachedReuse: true };
  }
  budget.consume("page");

  let local: ExtractedPage | undefined; let blocked = false; let failure: AwraError | undefined;
  try {
    const fetchTimeoutMs = budget.boundedTimeout(10_000, { phase: "collection", minMs: 3_500 });
    const r = await safeFetch(url, { signal: budget.signal, timeoutMs: fetchTimeoutMs });
    if (r.status >= 400) {
      blocked = NO_FALLBACK.has(r.status);
      throw new AwraError("WEBSITE_INACCESSIBLE", `Website returned HTTP ${r.status}`, { status: r.status });
    }
    local = extractHtml(r.body.toString("utf8"), r.finalUrl);
    if (BOT.test(local.title) && local.text.length < 500) { blocked = true; local = undefined; throw new AwraError("WEBSITE_INACCESSIBLE", "Page is behind a bot check; not bypassed"); }
    budget.researchProviders.nativeFetchReads++;
    budget.researchProviders.cheerioExtractions++;
  } catch (e) {
    if (!isAwraError(e)) throw e;
    if (["CANCELLED", "UNSAFE_URL", "INVALID_URL", "UNSUPPORTED_CONTENT"].includes(e.code)) throw e;
    failure = e;
  }

  const thin = !local || local.text.length < 300;
  if (local && !thin) return cacheSet(key, local, budget);
  if (blocked || opts.allowExternal === false) { if (local) return cacheSet(key, local, budget); throw failure!; }

  // Only invoke external extraction providers if collection time budget still has headroom
  if (budget.remainingCollectionMs() < 4_000) {
    if (local) return cacheSet(key, local, budget);
    throw failure ?? new AwraError("TIMEOUT", "Collection time window reached before external extraction");
  }

  await assertPublicUrl(url); // validate for all external providers too
  const tryExt: [string, () => Promise<ExtractedPage>][] = [];
  if (!caches.availability.get("jina")) {
    tryExt.push(["jina", () => {
      budget.consume("externalExtract");
      budget.researchProviders.externalExtractionFallbacks++;
      return jina(url, f, budget.signal, budget.boundedTimeout(12_000, { phase: "collection", minMs: 4_000 }));
    }]);
  }
  if (env.firecrawlKey() && !caches.availability.get("firecrawl")) {
    tryExt.push(["firecrawl", async () => {
      budget.consume("externalExtract");
      budget.consume("firecrawl");
      budget.researchProviders.externalExtractionFallbacks++;
      return firecrawl(url, f, budget.signal, budget.boundedTimeout(18_000, { phase: "collection", minMs: 5_000 }));
    }]);
  }
  for (const [name, run] of tryExt) {
    if (!budget.canUse("externalExtract") || budget.remainingCollectionMs() < 3_500) break;
    try {
      const p = await run();
      if (name === "jina") budget.researchProviders.jinaReaderExtractions++;
      else if (name === "firecrawl") budget.researchProviders.firecrawlExtractions++;
      if (p.text.length >= (local?.text.length ?? 0)) {
        // Preserve links & metadata already discovered locally when upgrading thin HTML via external reader
        local = local ? {
          ...p,
          title: p.title || local.title,
          h1: p.h1 || local.h1,
          profileName: p.profileName || local.profileName,
          profileBio: p.profileBio || local.profileBio,
          internalLinks: p.internalLinks.length ? p.internalLinks : local.internalLinks,
          externalLinks: p.externalLinks.length ? p.externalLinks : local.externalLinks,
          documentLinks: p.documentLinks.length ? p.documentLinks : local.documentLinks,
          publishedDate: p.publishedDate ?? local.publishedDate,
          modifiedDate: p.modifiedDate ?? local.modifiedDate,
        } : p;
        if (local.text.length >= 300) break;
      }
    } catch (e) {
      if (isAwraError(e) && (e.code === "CANCELLED" || e.code === "BUDGET_EXHAUSTED")) { if (local) break; throw e; }
      caches.availability.set(name, { reason: isAwraError(e) ? e.code : "failed" }, 120_000);
      budget.warnings.push(`${name} extraction failed for ${new URL(url).hostname} (${isAwraError(e) ? e.code : "error"})`);
    }
  }
  if (!local) throw failure ?? new AwraError("EXTRACTION_FAILED", "Could not extract page content");
  return cacheSet(key, local, budget);
}
function cacheSet(key: string, p: ExtractedPage, budget: Budget) {
  const validity = detectInvalidContent({ title: p.title, text: p.text, url: p.url });
  const enriched: ExtractedPage = validity.invalid ? { ...p, invalidReason: validity.reason } : p;
  if (!validity.invalid) budget.pagesRetrieved++;
  caches.extraction.set(key, enriched);
  return enriched;
}

export function pageToSource(
  p: ExtractedPage,
  targetEntitiesOrDomain?: TargetEntity[] | string,
  origin: ResearchSource["origin"] = "site_discovery",
  terms: string[] = [],
): ResearchSource {
  const thin = p.text.length < 300;
  const entities = Array.isArray(targetEntitiesOrDomain) ? targetEntitiesOrDomain : [];
  const fallbackDom = typeof targetEntitiesOrDomain === "string" ? targetEntitiesOrDomain : undefined;
  const cls = classifySourceOwnership(p.canonicalUrl || p.url, entities, {
    authorHint: p.profileName ?? p.entityOrg,
    officialDomainFallback: fallbackDom,
    title: p.title,
    snippet: p.description ?? p.text.slice(0, 400),
  });
  const s: ResearchSource = {
    id: sourceId(p.canonicalUrl || p.url),
    title: p.title,
    url: p.url,
    canonicalUrl: p.canonicalUrl || normalizeUrl(p.url),
    domain: new URL(p.url).hostname.replace(/^www\./, ""),
    hostingDomain: cls.hostingDomain || new URL(p.url).hostname.replace(/^www\./, ""),
    publisher: cls.publisher,
    contentAuthor: cls.contentAuthor,
    ownership: cls.ownership,
    documentPurpose: cls.documentPurpose,
    authorityTier: cls.authorityTier,
    authorityNotes: cls.authorityNotes,
    metaDescription: p.description,
    provenance: cls.provenance,
    type: cls.type,
    origin,
    publishedDate: p.publishedDate ?? p.modifiedDate,
    accessDate: p.fetchedAt,
    text: p.text,
    excerpts: [],
    extractionMethod: p.method,
    extractionStatus: thin ? "partial" : "ok",
    completeness: thin || p.truncated ? "partial_page" : "full_page",
    contentHash: hashText(p.text),
    cachedReuse: p.cachedReuse,
  };
  s.excerpts = collectEvidence(s, terms);
  return s;
}

// ---- Public PDFs ----
export type PublicDocument = { title: string; url: string; associatedPage: string; relevance: number; accessStatus: "unchecked" | "accessible" | "inaccessible" | "unsupported" };
const DOC_HINT = /(pricing|price|datasheet|whitepaper|white-paper|security|compliance|report|brochure|overview|terms|privacy|case-study|guide)/i;

export function discoverDocuments(p: ExtractedPage, max = 5): PublicDocument[] {
  return p.documentLinks.map((l) => ({ title: l.text || decodeURIComponent(l.url.split("/").pop() ?? "document"), url: l.url, associatedPage: p.url,
    relevance: (DOC_HINT.test(l.url) ? 2 : 0) + (DOC_HINT.test(l.text) ? 2 : 0) + (l.text ? 1 : 0), accessStatus: "unchecked" as const }))
    .sort((a, b) => b.relevance - a.relevance).slice(0, max);
}

export async function extractPdf(
  doc: PublicDocument,
  budget: Budget,
  targetEntitiesOrDomain?: TargetEntity[] | string,
): Promise<ResearchSource> {
  budget.consume("pdf"); budget.consume("page");
  try {
    const r = await safeFetch(doc.url, { signal: budget.signal, maxBytes: 8_000_000, timeoutMs: 20_000, accept: ["application/pdf"] });
    if (r.status >= 400) { doc.accessStatus = "inaccessible"; throw new AwraError("WEBSITE_INACCESSIBLE", `PDF returned HTTP ${r.status}`); }
    const { extractText, getDocumentProxy } = await import("unpdf");
    const pdf = await getDocumentProxy(new Uint8Array(r.body));
    const { text } = await extractText(pdf, { mergePages: true });
    const t = clean(String(text)).slice(0, MAX_TEXT);
    if (t.length < 100) { doc.accessStatus = "unsupported"; throw new AwraError("UNSUPPORTED_CONTENT", "PDF has no extractable text (OCR not supported)"); }
    doc.accessStatus = "accessible"; budget.pagesRetrieved++;
    const entities = Array.isArray(targetEntitiesOrDomain) ? targetEntitiesOrDomain : [];
    const fallbackDom = typeof targetEntitiesOrDomain === "string" ? targetEntitiesOrDomain : undefined;
    const cls = classifySourceOwnership(r.finalUrl, entities, { isPdf: true, officialDomainFallback: fallbackDom });
    const dom = new URL(r.finalUrl).hostname.replace(/^www\./, "");
    const s: ResearchSource = {
      id: sourceId(r.finalUrl),
      title: doc.title,
      url: r.finalUrl,
      canonicalUrl: normalizeUrl(r.finalUrl),
      domain: dom,
      hostingDomain: cls.hostingDomain || dom,
      publisher: cls.publisher,
      contentAuthor: cls.contentAuthor,
      ownership: cls.ownership,
      provenance: `${cls.provenance}:pdf`,
      type: "public_pdf",
      origin: "pdf_link",
      accessDate: new Date().toISOString(),
      text: t,
      excerpts: [],
      extractionMethod: "pdf_text",
      extractionStatus: "ok",
      completeness: String(text).length > MAX_TEXT ? "partial_page" : "full_page",
      contentHash: hashText(t),
    };
    s.excerpts = collectEvidence(s);
    return s;
  } catch (e) {
    if (isAwraError(e)) { if (doc.accessStatus === "unchecked") doc.accessStatus = e.code === "UNSUPPORTED_CONTENT" ? "unsupported" : "inaccessible"; throw e; }
    doc.accessStatus = "unsupported";
    throw new AwraError("EXTRACTION_FAILED", "PDF could not be parsed");
  }
}
