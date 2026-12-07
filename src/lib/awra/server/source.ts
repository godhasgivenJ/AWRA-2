import { createHash } from "node:crypto";
import type {
  DocumentPurpose,
  RelevanceOutcome,
  SourceAuthorityTier,
  SourceOwnershipCategory,
  TargetEntity,
} from "../schema.ts";
import type { SearchResult } from "./search.ts";

export type SourceType =
  | "official_website"
  | "official_documentation"
  | "news_article"
  | "independent_review"
  | "community_discussion"
  | "public_pdf"
  | "other_public";
export type Completeness = "full_page" | "partial_page" | "search_snippet_only";
export type ExtractionMethod = "fetch_cheerio" | "jina_reader" | "firecrawl" | "pdf_text" | "search_snippet";
export type ExtractionStatus = "ok" | "partial" | "failed";

export type ResearchSource = {
  id: string;
  title: string;
  url: string;
  canonicalUrl: string;
  domain: string;
  hostingDomain: string;
  publisher: string;
  contentAuthor?: string;
  ownership: SourceOwnershipCategory;
  documentPurpose?: DocumentPurpose;
  authorityTier?: SourceAuthorityTier;
  authorityNotes?: string[];
  metaDescription?: string;
  provenance: string;
  relevanceOutcome?: RelevanceOutcome;
  relevanceReason?: string;
  type: SourceType;
  origin: "user_provided" | "site_discovery" | "web_search" | "pdf_link";
  publishedDate?: string; // only when found in the source; never invented
  accessDate: string;
  text: string;
  excerpts: Evidence[];
  extractionMethod: ExtractionMethod;
  extractionStatus: ExtractionStatus;
  completeness: Completeness;
  contentHash?: string;
  cachedReuse?: boolean;
};

/** Every extracted fact keeps its provenance. Claims are source-reported until verified downstream. */
export type Evidence = {
  sourceId: string;
  url: string;
  excerpt: string;
  kind: "figure" | "price" | "date" | "term";
  completeness: Completeness;
  basis: "source_reported";
};

const TRACKING =
  /^(utm_.*|fbclid|gclid|dclid|msclkid|mc_.*|_hsenc|_hsmi|ref|ref_src|igshid|yclid|cid|trk|source|si|spm|uselang|lang|hl|locale|setlang|gl|mkt|mobileaction|useskin|veaction)$/i;
const REVIEW_PAGINATION_PARAMS =
  /^(page|paged|p|sort|order|stars|rating|filter|languages?|date|tab|review_page|offset|start|b)$/i;
const NON_EN_LOCALE_SEGMENT =
  /^(?:es|de|fr|ja|ko|zh|zh-cn|zh-tw|zh-hans|zh-hant|pt|pt-br|ru|it|pl|nl|tr|ar|vi|id|th|uk|sv|da|fi|no|cs|hu|ro|he|hi|bn|ms|el|fa)$/i;
const NON_EN_LOCALE_PATH_RE =
  /^\/(es|de|fr|ja|ko|zh|zh-cn|zh-tw|zh-hans|zh-hant|pt|pt-br|ru|it|pl|nl|tr|ar|vi|id|th|uk|sv|da|fi|no|cs|hu|ro|he|hi|bn|ms|el|fa)(?:\/|$)/i;

const NEWS =
  /(techcrunch|reuters|bloomberg|theverge|wsj|ft|forbes|cnbc|nytimes|venturebeat|wired|arstechnica|businessinsider|zdnet|bbc|axios|wikipedia)\./i;
const REVIEW =
  /(g2|capterra|trustpilot|trustradius|getapp|softwareadvice|producthunt|glassdoor|sitejabber|consumerreports|softwarefinder|softwaresuggest|softwarereviews|sourceforge|alternativeto|peerspot|slashdot)\./i;
const REPUTABLE_AUTHORITY =
  /(techcrunch|reuters|bloomberg|theverge|wsj|ft\.com|forbes|cnbc|nytimes|wired|arstechnica|venturebeat|businessinsider|zdnet|bbc|axios|wikipedia\.org|sec\.gov|hbr\.org|stratechery|a16z|bvp\.com|mckinsey|forrester|gartner|interbrand|underconsideration|fastcompany|adweek|crunchbase|pitchbook|g2\.com|capterra|trustpilot|trustradius|producthunt)\b/i;

/** Detects sample/template/skill/demo repositories and non-corporate code files even inside a first-party GitHub/GitLab org. */
const SAMPLE_OR_TEMPLATE_REPO_RE =
  /(?:^|\/)(?:awesome-[^/]+|examples?|samples?|demos?|templates?|starter-?kits?|boilerplates?|prompts?|skills?|playbooks?)(?:\/|$)/i;
const CODE_BLOB_TEMPLATE_RE =
  /\/(?:blob|tree)\/[^/]+\/.*(?:skill\.md|prompt|template|example|sample|gtm-|playbook|starter|demo)/i;

/** General-purpose parasite-SEO / low-authority heuristics (never a blanket domain blacklist). */
const SUSPICIOUS_SUBDOMAIN_PREFIX_RE = /^(?:api|metabase|pocketguides|cdn|mail|shop|store|staging|dev|test|admin|portal|billing|status|img|static)\./i;
const UNRELATED_DOMAIN_TOPIC_RE =
  /(?:jewelry|sanctuary|animaldiversity|recipe|casino|payday|loan|dentist|plumber|wedding|flowers|church|astrology|horoscope|lyrics|ringtone|wallpaper|networth)/i;
const CLICKBAIT_SPAM_TITLE_RE =
  /\b(?:hidden\s+(?:story|hands|truth|secrets?)\s+behind|billion-?dollar\s+empire|diversity\s+networth|find\s+us\s+lawyers|you\s+won't\s+believe|shocking\s+truth)\b/i;
const THIN_SEO_AGGREGATOR_RE =
  /(?:businessmodelcanvastemplate|canvasbusinessmodel|businessmodelanalyst|fernfortuniversity|oboe\.com|polaris7|swotanalysis|portersfiveforces|pestleanalysis|mbaskool|panmore|essay48|case48|vizologi|brandsownedby|2slides|colorcode\.tools|loftlyy|startupintros|brandcenter\.gallery|founders\.io|comparably|owler|craft\.co)\b/i;
const COMMUNITY =
  /(reddit|news\.ycombinator|stackoverflow|stackexchange|quora|discord|medium|dev\.to|substack|hashnode)\./i;
const ANALYSIS_PUBLISHERS =
  /(hbr\.org|stratechery|a16z|bvp\.com|mckinsey|forrester|gartner|interbrand|brandnew|underconsideration|designstudio|pentagram|koto|fastcompany|adweek|adage|brandfolder|brandingmag|logopedia|fandom|comparably|owler|craft\.co|crunchbase|pitchbook|similarweb)/i;

/** Confirmed GitHub corporate paths (never arbitrary user/org repositories). */
const GITHUB_OFFICIAL_PATHS = new Set([
  "about",
  "features",
  "enterprise",
  "pricing",
  "team",
  "security",
  "trust-center",
  "sponsors",
  "solutions",
  "customer-stories",
  "logos",
  "brand",
  "resources",
  "newsroom",
  "press",
  "site",
  "careers",
  "mobile",
  "cli",
  "copilot",
  "actions",
  "codespaces",
  "issues",
  "discussions",
  "packages",
  "marketplace",
  "education",
  "nonprofit",
  "readme",
  "git-guides",
]);

const GITHUB_OFFICIAL_SUBDOMAINS = new Set([
  "docs.github.com",
  "brand.github.com",
  "github.blog",
  "resources.github.com",
  "support.github.com",
  "githubstatus.com",
  "skills.github.com",
  "education.github.com",
  "partner.github.com",
  "socialimpact.github.com",
  "octoverse.github.com",
]);

const PARENT_DOMAIN_HINTS: Record<string, string[]> = {
  microsoft: ["microsoft.com", "news.microsoft.com", "blogs.microsoft.com"],
  openai: ["openai.com", "help.openai.com"],
  anthropic: ["anthropic.com", "docs.anthropic.com"],
  google: ["google.com", "blog.google", "ai.google.dev", "deepmind.google"],
  alphabet: ["abc.xyz", "google.com", "blog.google"],
  meta: ["meta.com", "about.fb.com"],
  amazon: ["aboutamazon.com", "amazon.com"],
  anysphere: ["anysphere.inc", "cursor.com"],
};

export function isReviewDomain(host: string, pathAndTitle = ""): boolean {
  if (REVIEW.test(host.toLowerCase())) return true;
  const low = pathAndTitle.toLowerCase();
  if (/\/reviews?(?:\/|$|\?)/.test(low) && /\b(pros\s*&?\s*cons|verified\s+reviews|out\s+of\s+5|customer\s+reviews|user\s+reviews)\b/.test(low)) {
    return true;
  }
  return false;
}

export function normalizeUrl(raw: string): string {
  const u = new URL(raw);
  u.hash = "";
  u.username = "";
  u.password = "";
  u.hostname = u.hostname.toLowerCase().replace(/^www\./, "");
  const isReview = isReviewDomain(u.hostname);
  for (const k of [...u.searchParams.keys()]) {
    if (TRACKING.test(k) || (isReview && REVIEW_PAGINATION_PARAMS.test(k))) {
      u.searchParams.delete(k);
    }
  }
  u.searchParams.sort();
  if (isReview) {
    u.pathname = u.pathname.replace(/\/page\/\d+\/?$/i, "");
  }
  if (u.pathname.length > 1) u.pathname = u.pathname.replace(/\/+$/, "") || "/";
  return u.toString();
}

/** True when a URL clearly targets a non-English localized variant while English is requested. */
export function isNonTargetLocaleUrl(rawUrl: string, targetLanguage = "English"): boolean {
  if (targetLanguage && targetLanguage.toLowerCase() !== "english" && targetLanguage.toLowerCase() !== "auto") {
    return false;
  }
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.toLowerCase().replace(/^www\./, "");
    const firstLabel = host.split(".")[0] ?? "";
    if (host.split(".").length >= 3 && NON_EN_LOCALE_SEGMENT.test(firstLabel)) return true;
    if (NON_EN_LOCALE_PATH_RE.test(u.pathname)) return true;
    const langParam = u.searchParams.get("uselang") ?? u.searchParams.get("lang") ?? u.searchParams.get("hl") ?? u.searchParams.get("locale");
    if (langParam && !/^en(?:[-_]|$)/i.test(langParam.trim())) return true;
    return false;
  } catch {
    return false;
  }
}

/**
 * Canonical equivalence key for preventing duplicate retrieval attempts across
 * http/https, www/apex, locale path/subdomain variants, and tracking parameters.
 */
export function canonicalPageEquivalenceKey(rawUrl: string): string {
  try {
    const u = new URL(normalizeUrl(rawUrl));
    const labels = u.hostname.toLowerCase().replace(/^www\./, "").split(".");
    const host = labels.length >= 3 && NON_EN_LOCALE_SEGMENT.test(labels[0]) ? labels.slice(1).join(".") : labels.join(".");
    const path = u.pathname.replace(NON_EN_LOCALE_PATH_RE, "/").replace(/\/+$/, "") || "/";
    return `${host}${path}${u.search}`.toLowerCase();
  } catch {
    return rawUrl.trim().toLowerCase().replace(/\/+$/, "");
  }
}

export const sourceId = (url: string) =>
  "src_" + createHash("sha1").update(normalizeUrl(url)).digest("hex").slice(0, 12);

export const hashText = (t: string) =>
  createHash("sha1").update(t.replace(/\s+/g, " ").trim().toLowerCase()).digest("hex");

/** Canonical key for collapsing paginated review URLs on the same platform for the same target. */
export function reviewDedupeKey(rawUrl: string): string | null {
  try {
    const u = new URL(normalizeUrl(rawUrl));
    if (!isReviewDomain(u.hostname)) return null;
    const path = u.pathname.replace(/\/(reviews?|page\/\d+)$/i, "").replace(/\/+$/, "");
    return `review:${u.hostname}${path}`;
  } catch {
    return null;
  }
}

/** Checks whether a URL points to a sample, template, prompt, skill, or demo repository file rather than corporate documentation. */
export function isSampleOrTemplateRepoUrl(u: URL): boolean {
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  if (!/(?:^|\.)(github\.com|gitlab\.com|bitbucket\.org)$/.test(host)) return false;
  const p = u.pathname.toLowerCase();
  return SAMPLE_OR_TEMPLATE_REPO_RE.test(p) || CODE_BLOB_TEMPLATE_RE.test(p) || /\/blob\/[^/]+\//.test(p);
}

/**
 * Multi-signal source authority & trustworthiness assessment (general-purpose heuristics, not a static blacklist).
 * Distinguishes primary official sources, high-authority independent reporting, standard web pages,
 * thin SEO/aggregator sites, and suspicious parasite-SEO / mismatched-topic subdomains.
 */
export function assessSourceAuthority(input: {
  url: string;
  title?: string;
  snippet?: string;
  ownership: SourceOwnershipCategory;
  documentPurpose?: DocumentPurpose;
  targetEntities?: TargetEntity[];
}): { tier: SourceAuthorityTier; scoreDelta: number; notes: string[] } {
  const notes: string[] = [];
  let host = "";
  let path = "";
  try {
    const u = new URL(input.url);
    host = u.hostname.toLowerCase().replace(/^www\./, "");
    path = u.pathname.toLowerCase();
  } catch {
    return { tier: "low", scoreDelta: -3, notes: ["Unparseable URL"] };
  }

  if (input.documentPurpose === "sample_or_template_repo") {
    return { tier: "low", scoreDelta: -10, notes: ["Sample, skill, or template repository file — not corporate strategy evidence"] };
  }

  if (
    input.ownership === "TARGET_OFFICIAL" ||
    input.ownership === "OFFICIAL_DOCUMENTATION" ||
    input.ownership === "PARENT_COMPANY_OFFICIAL"
  ) {
    return { tier: "primary", scoreDelta: 6, notes: ["Confirmed primary or parent-company source"] };
  }

  const title = (input.title ?? "").trim();
  const hay = `${title} ${input.snippet ?? ""}`;

  let penalty = 0;
  // 1. Suspicious technical/unrelated subdomain hosting editorial blog/article paths (parasite SEO hallmark)
  if (SUSPICIOUS_SUBDOMAIN_PREFIX_RE.test(host) && /\/(article|articles|post|posts|blog|news|story)\//i.test(path)) {
    penalty += 8;
    notes.push(`Suspicious subdomain (${host}) hosting editorial article path`);
  }
  // 2. Domain-topic mismatch: unrelated consumer/non-tech host publishing tech/corporate biography
  const entityNames = (input.targetEntities ?? []).map((e) => e.name.toLowerCase());
  const domainMatchesTarget = entityNames.some((n) => n.length >= 3 && host.includes(n.replace(/[^a-z0-9]/g, "")));
  if (!domainMatchesTarget && UNRELATED_DOMAIN_TOPIC_RE.test(host)) {
    penalty += 7;
    notes.push(`Domain topic mismatch (${host}) for researched entity`);
  }
  // 3. Clickbait / spammy title signals
  if (CLICKBAIT_SPAM_TITLE_RE.test(hay)) {
    penalty += 5;
    notes.push("Clickbait or low-credibility title indicators");
  }
  if (penalty >= 7) {
    return { tier: "suspicious", scoreDelta: -penalty, notes };
  }

  // 4. Reputable independent reporting, analysis, or established review platforms
  if (REPUTABLE_AUTHORITY.test(host) || input.ownership === "THIRD_PARTY_REPORTING") {
    return { tier: "high", scoreDelta: 3, notes: ["Credible independent publisher or established review platform"] };
  }
  if (input.ownership === "CUSTOMER_REVIEW") {
    return { tier: "standard", scoreDelta: 1, notes: ["Recognized customer review platform"] };
  }

  // 5. Thin SEO / brand-swatch / template aggregators (usable as secondary context, not primary authority)
  if (THIN_SEO_AGGREGATOR_RE.test(host) || penalty >= 4) {
    notes.push("Secondary aggregator or thin SEO reference site");
    return { tier: "low", scoreDelta: -2, notes };
  }

  return { tier: "standard", scoreDelta: 0, notes };
}

/** Checks whether a github.com URL is an official GitHub company/first-party page vs sample repo vs arbitrary user repository. */
export function classifyGitHubUrlKind(
  u: URL,
  targetEntities: TargetEntity[] = [],
): "official_company" | "official_docs" | "first_party_sample_repo" | "target_scoped" | "user_repo_or_profile" {
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  const segs = u.pathname.split("/").filter(Boolean);
  const lowSegs = segs.map((s) => s.toLowerCase());

  if (host === "docs.github.com" || host === "brand.github.com" || host === "support.github.com" || host === "skills.github.com") {
    return "official_docs";
  }
  if (GITHUB_OFFICIAL_SUBDOMAINS.has(host)) {
    return "official_company";
  }
  if (host.endsWith(".github.io")) {
    return "user_repo_or_profile";
  }
  if (host !== "github.com") return "user_repo_or_profile";

  // Check if URL matches a platform-hosted target entity (e.g. researching github.com/acme/widget specifically)
  for (const te of targetEntities) {
    if (te.isPlatformHosted && te.domain === "github.com" && te.scopedPathPrefix) {
      const pref = te.scopedPathPrefix.toLowerCase().replace(/\/+$/, "");
      const p = u.pathname.toLowerCase();
      if (p === pref || p.startsWith(pref + "/")) return "target_scoped";
    }
  }

  // Root homepage or confirmed corporate path on github.com
  if (segs.length === 0) return "official_company";
  if (GITHUB_OFFICIAL_PATHS.has(lowSegs[0])) return "official_company";
  if (lowSegs[0] === "orgs" && lowSegs[1] === "github") return "official_company";

  // Confirmed first-party org repo (github.com/github/...): distinguish sample/template/skill repos from corporate pages!
  if (lowSegs[0] === "github") {
    if (segs.length >= 2 && isSampleOrTemplateRepoUrl(u)) {
      return "first_party_sample_repo";
    }
    return "official_company";
  }

  // Anything else on github.com/{user} or github.com/{user}/{repo} is user-generated!
  return "user_repo_or_profile";
}

function publisherLabelFromHost(host: string): string {
  const clean = host.toLowerCase().replace(/^www\./, "");
  const parts = clean.split(".");
  if (parts.length >= 2) {
    const stem = parts.length >= 3 && ["co", "com", "org", "gov", "edu"].includes(parts[parts.length - 2])
      ? parts[parts.length - 3]
      : parts[parts.length - 2];
    if (stem) return stem[0].toUpperCase() + stem.slice(1);
  }
  return clean;
}

export type OwnershipClassification = {
  ownership: SourceOwnershipCategory;
  documentPurpose: DocumentPurpose;
  authorityTier: SourceAuthorityTier;
  authorityNotes: string[];
  type: SourceType;
  hostingDomain: string;
  publisher: string;
  contentAuthor?: string;
  provenance: string;
};

/**
 * Multi-signal source ownership, document-purpose, and authority classifier.
 * Distinguishes publisher ownership from document purpose (e.g. a first-party sample/skill template repo
 * is NOT corporate brand strategy evidence), recognizes review platforms generically, and never treats
 * a third-party publisher's own website as official for the researched entity.
 */
export function classifySourceOwnership(
  rawUrl: string,
  targetEntities: TargetEntity[] = [],
  opts: { isPdf?: boolean; authorHint?: string; officialDomainFallback?: string; title?: string; snippet?: string } = {},
): OwnershipClassification {
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    return {
      ownership: "UNKNOWN",
      documentPurpose: "unknown",
      authorityTier: "low",
      authorityNotes: ["Unparseable URL"],
      type: "other_public",
      hostingDomain: "",
      publisher: "Unknown",
      provenance: "unknown_url",
    };
  }
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  const pathLow = u.pathname.toLowerCase();
  const segs = u.pathname.split("/").filter(Boolean);
  const lowSegs = segs.map((s) => s.toLowerCase());
  const isPdf = Boolean(opts.isPdf || pathLow.endsWith(".pdf"));

  const finalize = (base: Omit<OwnershipClassification, "authorityTier" | "authorityNotes">): OwnershipClassification => {
    const auth = assessSourceAuthority({
      url: rawUrl,
      title: opts.title,
      snippet: opts.snippet,
      ownership: base.ownership,
      documentPurpose: base.documentPurpose,
      targetEntities,
    });
    return { ...base, authorityTier: auth.tier, authorityNotes: auth.notes };
  };

  const researchingGitHubCompany = targetEntities.some(
    (e) => !e.isPlatformHosted && (e.domain === "github.com" || e.officialDomains.includes("github.com")),
  );
  const nonPlatformTargets = targetEntities.filter((e) => !e.isPlatformHosted);
  const platformTargets = targetEntities.filter((e) => e.isPlatformHosted);

  // 1. GitHub platform-specific ownership & document-purpose rules
  if (host === "github.com" || host.endsWith(".github.com") || host === "github.blog" || host.endsWith(".github.io") || GITHUB_OFFICIAL_SUBDOMAINS.has(host)) {
    const ghKind = classifyGitHubUrlKind(u, targetEntities);
    if (ghKind === "target_scoped") {
      const te = platformTargets.find((e) => e.domain === "github.com");
      return finalize({
        ownership: pathLow.includes("/docs") || pathLow.includes("readme") ? "OFFICIAL_DOCUMENTATION" : "TARGET_OFFICIAL",
        documentPurpose: pathLow.includes("/docs") || pathLow.includes("readme") ? "product_documentation" : "corporate_page",
        type: isPdf ? "public_pdf" : "official_website",
        hostingDomain: host,
        publisher: te?.name ?? segs[0] ?? "GitHub",
        contentAuthor: opts.authorHint ?? segs[0],
        provenance: "target_scoped_github_entity",
      });
    }
    if (ghKind === "first_party_sample_repo") {
      return finalize({
        ownership: "COMMUNITY_CONTENT",
        documentPurpose: "sample_or_template_repo",
        type: isPdf ? "public_pdf" : "community_discussion",
        hostingDomain: host,
        publisher: "GitHub (Community/Sample Repository)",
        contentAuthor: opts.authorHint ?? segs[0],
        provenance: "first_party_sample_or_template_repo",
      });
    }
    if (ghKind === "official_docs") {
      const isBrand = host === "brand.github.com" || /brand|logo|typography|color/.test(pathLow);
      return finalize({
        ownership: researchingGitHubCompany ? "OFFICIAL_DOCUMENTATION" : "THIRD_PARTY_ANALYSIS",
        documentPurpose: isBrand ? "brand_guidelines" : "product_documentation",
        type: isPdf ? "public_pdf" : researchingGitHubCompany ? "official_documentation" : "other_public",
        hostingDomain: host,
        publisher: "GitHub",
        contentAuthor: "GitHub",
        provenance: researchingGitHubCompany ? "confirmed_github_docs" : "external_github_docs",
      });
    }
    if (ghKind === "official_company") {
      const isBrandPath = /\/(brand|logos|guidelines)(\/|$)/.test(pathLow);
      const isDocsPath = isBrandPath || /\/(docs?|documentation|site)(\/|$)/.test(pathLow);
      return finalize({
        ownership: researchingGitHubCompany
          ? isDocsPath
            ? "OFFICIAL_DOCUMENTATION"
            : "TARGET_OFFICIAL"
          : "PARTNER_OR_VENDOR",
        documentPurpose: isBrandPath ? "brand_guidelines" : isDocsPath ? "product_documentation" : "corporate_page",
        type: isPdf
          ? "public_pdf"
          : researchingGitHubCompany
            ? isDocsPath
              ? "official_documentation"
              : "official_website"
            : "other_public",
        hostingDomain: host,
        publisher: "GitHub",
        contentAuthor: "GitHub",
        provenance: researchingGitHubCompany ? "confirmed_github_company_page" : "third_party_github_page",
      });
    }
    // Check if this repo belongs to a confirmed org account of a non-GitHub target (excluding sample/template repos!)
    const owner = lowSegs[0] ?? "";
    const matchingTargetOrg = nonPlatformTargets.find(
      (te) =>
        te.confirmedOrgAccounts.includes(owner) ||
        (owner.length >= 3 && te.name.toLowerCase().replace(/[^a-z0-9]/g, "") === owner.replace(/[^a-z0-9]/g, "")),
    );
    if (matchingTargetOrg && !researchingGitHubCompany) {
      if (isSampleOrTemplateRepoUrl(u)) {
        return finalize({
          ownership: "COMMUNITY_CONTENT",
          documentPurpose: "sample_or_template_repo",
          type: isPdf ? "public_pdf" : "community_discussion",
          hostingDomain: host,
          publisher: `${matchingTargetOrg.name} (Sample/Template Repository)`,
          contentAuthor: segs[0],
          provenance: "first_party_sample_or_template_repo",
        });
      }
      return finalize({
        ownership: "OFFICIAL_DOCUMENTATION",
        documentPurpose: "product_documentation",
        type: isPdf ? "public_pdf" : "official_documentation",
        hostingDomain: host,
        publisher: matchingTargetOrg.name,
        contentAuthor: segs[0],
        provenance: "confirmed_target_github_org",
      });
    }
    return finalize({
      ownership: "USER_GENERATED_REPOSITORY",
      documentPurpose: "community_resource",
      type: isPdf ? "public_pdf" : "community_discussion",
      hostingDomain: host,
      publisher: host.endsWith(".github.io") ? host.replace(/\.github\.io$/, "") : segs[0] || "GitHub user",
      contentAuthor: opts.authorHint ?? (host.endsWith(".github.io") ? host.replace(/\.github\.io$/, "") : segs[0]),
      provenance: "user_generated_github_repository",
    });
  }

  // 2. Other UGC / wiki-hosting platforms: LinkedIn, YouTube, Notion, user-created fan wikis on wiki-hosting platforms
  const WIKI_HOST_CORP_SUBS = new Set(["about", "community", "support", "help", "press", "news", "blog", "developers", "dev", "www"]);
  const COMMUNITY_FORUM_PATH_RE = /^\/(?:f(?:\/|$)|forums?(?:\/|$)|discussions?(?:\/|$)|threads?(?:\/|$)|t\/\d|topic\/|wiki\/(?:user_blog:|user:|message_wall:|thread:|board:))/i;
  if (host.endsWith(".fandom.com") || host.endsWith(".wikia.com")) {
    const sub = host.split(".")[0] ?? "";
    const isForumOrUserThread = COMMUNITY_FORUM_PATH_RE.test(pathLow);
    const isWikiArticle = pathLow.startsWith("/wiki/") || !WIKI_HOST_CORP_SUBS.has(sub);
    if (isForumOrUserThread) {
      return finalize({
        ownership: "COMMUNITY_CONTENT",
        documentPurpose: "community_resource",
        type: isPdf ? "public_pdf" : "community_discussion",
        hostingDomain: host,
        publisher: sub === "community" ? "Fandom Community Forums (User Discussion)" : `${sub} Community Forum (User Discussion)`,
        contentAuthor: opts.authorHint ?? "Community forum contributors",
        provenance: "community_forum_post",
      });
    }
    if (isWikiArticle && !WIKI_HOST_CORP_SUBS.has(sub)) {
      return finalize({
        ownership: "COMMUNITY_CONTENT",
        documentPurpose: "community_resource",
        type: isPdf ? "public_pdf" : "community_discussion",
        hostingDomain: host,
        publisher: `${sub} Wiki (Community-Contributed)`,
        contentAuthor: opts.authorHint ?? `${sub} wiki contributors`,
        provenance: "user_generated_wiki_subdomain",
      });
    }
  }
  if (host === "linkedin.com" || host.endsWith(".linkedin.com")) {
    const scopedMatch = platformTargets.find(
      (te) => te.domain === "linkedin.com" && te.scopedPathPrefix && pathLow.startsWith(te.scopedPathPrefix.toLowerCase()),
    );
    if (scopedMatch) {
      return finalize({
        ownership: "TARGET_OFFICIAL",
        documentPurpose: "corporate_page",
        type: "official_website",
        hostingDomain: host,
        publisher: scopedMatch.name,
        contentAuthor: scopedMatch.name,
        provenance: "target_linkedin_profile",
      });
    }
    if (lowSegs[0] === "company" && lowSegs[1]) {
      const slugMatch = nonPlatformTargets.find(
        (te) => te.name.toLowerCase().replace(/[^a-z0-9]/g, "") === lowSegs[1].replace(/[^a-z0-9]/g, ""),
      );
      if (slugMatch) {
        return finalize({
          ownership: "TARGET_OFFICIAL",
          documentPurpose: "corporate_page",
          type: "official_website",
          hostingDomain: host,
          publisher: slugMatch.name,
          contentAuthor: slugMatch.name,
          provenance: "confirmed_linkedin_company_page",
        });
      }
    }
    return finalize({
      ownership: "COMMUNITY_CONTENT",
      documentPurpose: "community_resource",
      type: "community_discussion",
      hostingDomain: host,
      publisher: "LinkedIn",
      contentAuthor: opts.authorHint ?? segs[1],
      provenance: "linkedin_ugc",
    });
  }

  if (host === "youtube.com" || host === "m.youtube.com" || host === "youtu.be") {
    const scopedMatch = platformTargets.find(
      (te) => te.domain.includes("youtube.com") && te.scopedPathPrefix && pathLow.startsWith(te.scopedPathPrefix.toLowerCase()),
    );
    if (scopedMatch) {
      return finalize({
        ownership: "TARGET_OFFICIAL",
        documentPurpose: "corporate_page",
        type: "official_website",
        hostingDomain: host,
        publisher: scopedMatch.name,
        contentAuthor: scopedMatch.name,
        provenance: "target_youtube_channel",
      });
    }
    return finalize({
      ownership: "COMMUNITY_CONTENT",
      documentPurpose: "community_resource",
      type: "community_discussion",
      hostingDomain: host,
      publisher: "YouTube",
      contentAuthor: opts.authorHint ?? segs[0],
      provenance: "youtube_ugc",
    });
  }

  if (host.endsWith(".notion.site")) {
    const scopedMatch = platformTargets.find((te) => te.domain === host);
    return finalize({
      ownership: scopedMatch ? "TARGET_OFFICIAL" : "COMMUNITY_CONTENT",
      documentPurpose: scopedMatch ? "product_documentation" : "community_resource",
      type: scopedMatch ? "official_website" : "other_public",
      hostingDomain: host,
      publisher: scopedMatch?.name ?? host.replace(/\.notion\.site$/, ""),
      contentAuthor: opts.authorHint,
      provenance: scopedMatch ? "target_notion_publication" : "notion_ugc_publication",
    });
  }

  // 3. Target's own official domains (for non-GitHub companies/websites)
  const officialDomains = new Set<string>();
  for (const te of nonPlatformTargets) {
    if (te.domain !== "github.com") officialDomains.add(te.domain.toLowerCase());
    for (const d of te.officialDomains ?? []) {
      if (d.toLowerCase() !== "github.com") officialDomains.add(d.toLowerCase());
    }
  }
  if (!targetEntities.length && opts.officialDomainFallback && opts.officialDomainFallback !== "github.com") {
    officialDomains.add(opts.officialDomainFallback.toLowerCase().replace(/^www\./, ""));
  }

  const matchedOfficialTarget = nonPlatformTargets.find((te) => {
    const doms = [te.domain, ...(te.officialDomains ?? [])].filter((d) => d.toLowerCase() !== "github.com");
    return doms.some((d) => host === d.toLowerCase() || host.endsWith("." + d.toLowerCase()));
  });
  const matchesFallbackOfficial =
    !targetEntities.length &&
    [...officialDomains].some((d) => host === d || host.endsWith("." + d));

  if (matchedOfficialTarget || matchesFallbackOfficial) {
    // Separate user-authored forum/discussion threads on community.* or forum.* subdomains from official statements
    if (/^(community|forum|forums|discuss)\./.test(host) && COMMUNITY_FORUM_PATH_RE.test(pathLow)) {
      return finalize({
        ownership: "COMMUNITY_CONTENT",
        documentPurpose: "community_resource",
        type: isPdf ? "public_pdf" : "community_discussion",
        hostingDomain: host,
        publisher: `${matchedOfficialTarget?.name ?? publisherLabelFromHost(host)} Community Forum`,
        contentAuthor: opts.authorHint ?? "Community forum contributors",
        provenance: "community_forum_post",
      });
    }
    const isBrand = /^brand\./.test(host) || /\/(brand|guidelines|logos?)(\/|$)/.test(pathLow);
    const isDocs =
      isBrand ||
      /^(docs|developer|developers|help|support)\./.test(host) ||
      /\/(docs?|documentation|help|api|developers?)(\/|$)/.test(pathLow);
    return finalize({
      ownership: isDocs ? "OFFICIAL_DOCUMENTATION" : "TARGET_OFFICIAL",
      documentPurpose: isBrand ? "brand_guidelines" : isDocs ? "product_documentation" : "corporate_page",
      type: isPdf ? "public_pdf" : isDocs ? "official_documentation" : "official_website",
      hostingDomain: host,
      publisher: matchedOfficialTarget?.name ?? publisherLabelFromHost(host),
      contentAuthor: matchedOfficialTarget?.name,
      provenance: isDocs ? "target_official_docs" : "target_official_website",
    });
  }

  // 4. Confirmed parent company official domains
  for (const te of nonPlatformTargets) {
    const parent = (te.parentCompany ?? te.parent ?? "").toLowerCase().trim();
    if (!parent) continue;
    const parentDomains = PARENT_DOMAIN_HINTS[parent] ?? [`${parent.replace(/\s+/g, "")}.com`];
    if (parentDomains.some((pd) => host === pd || host.endsWith("." + pd))) {
      return finalize({
        ownership: "PARENT_COMPANY_OFFICIAL",
        documentPurpose: "corporate_page",
        type: isPdf ? "public_pdf" : /news|blog|press/.test(host + pathLow) ? "news_article" : "other_public",
        hostingDomain: host,
        publisher: te.parentCompany ?? te.parent ?? publisherLabelFromHost(host),
        contentAuthor: te.parentCompany ?? te.parent,
        provenance: "parent_company_official",
      });
    }
  }

  // 5. Customer review platforms (domain list + path/title heuristic)
  if (isReviewDomain(host, `${pathLow} ${opts.title ?? ""} ${opts.snippet ?? ""}`) || (host.includes("gartner.com") && pathLow.includes("/reviews"))) {
    return finalize({
      ownership: "CUSTOMER_REVIEW",
      documentPurpose: "customer_review",
      type: isPdf ? "public_pdf" : "independent_review",
      hostingDomain: host,
      publisher: publisherLabelFromHost(host),
      contentAuthor: opts.authorHint,
      provenance: "customer_review_platform",
    });
  }

  // 6. Independent news & reference reporting
  if (NEWS.test(host) || /\/(news|press|newsroom)\//.test(pathLow)) {
    return finalize({
      ownership: "THIRD_PARTY_REPORTING",
      documentPurpose: "news_or_analysis",
      type: isPdf ? "public_pdf" : "news_article",
      hostingDomain: host,
      publisher: publisherLabelFromHost(host),
      contentAuthor: opts.authorHint,
      provenance: "independent_reporting",
    });
  }

  // 7. Marketplaces & Community / UGC discussion platforms
  if (/^(?:amazon\.|apps\.apple\.com|play\.google\.com)/i.test(host)) {
    const scopedMatch = platformTargets.find((te) => te.domain === host && te.scopedPathPrefix && pathLow.startsWith(te.scopedPathPrefix.toLowerCase()));
    return finalize({
      ownership: scopedMatch ? "TARGET_OFFICIAL" : "PARTNER_OR_VENDOR",
      documentPurpose: scopedMatch ? "corporate_page" : "community_resource",
      type: isPdf ? "public_pdf" : scopedMatch ? "official_website" : "other_public",
      hostingDomain: host,
      publisher: publisherLabelFromHost(host),
      contentAuthor: opts.authorHint,
      provenance: scopedMatch ? "target_marketplace_listing" : "marketplace_listing",
    });
  }

  if (COMMUNITY.test(host)) {
    const mediumAuthor = host === "medium.com" && segs[0]?.startsWith("@") ? segs[0] : undefined;
    const redditSub = host === "reddit.com" && lowSegs[0] === "r" && segs[1] ? `r/${segs[1]}` : undefined;
    const scopedMatch = platformTargets.find(
      (te) => te.domain === host && te.scopedPathPrefix && pathLow.startsWith(te.scopedPathPrefix.toLowerCase()),
    );
    return finalize({
      ownership: scopedMatch ? "TARGET_OFFICIAL" : "COMMUNITY_CONTENT",
      documentPurpose: "community_resource",
      type: isPdf ? "public_pdf" : scopedMatch ? "official_website" : "community_discussion",
      hostingDomain: host,
      publisher: publisherLabelFromHost(host),
      contentAuthor: opts.authorHint ?? mediumAuthor ?? redditSub ?? segs[0],
      provenance: scopedMatch ? "target_ugc_profile" : "community_ugc",
    });
  }

  // 8. Branding/design agencies, partner/vendor case studies vs independent analysis
  const isAgencyOrPartnerPath = /\/(case-stud(y|ies)|partners?|integrations?|customers?|work|portfolio|projects)\//i.test(pathLow);
  const isDesignAgencyHost = /(designstudio|pentagram|koto|interbrand|wolffolins|landor|siegelgale|collins|instrument|redantler|brandfolder)\./i.test(host);
  if (isAgencyOrPartnerPath || isDesignAgencyHost) {
    return finalize({
      ownership: "PARTNER_OR_VENDOR",
      documentPurpose: "news_or_analysis",
      type: isPdf ? "public_pdf" : "other_public",
      hostingDomain: host,
      publisher: publisherLabelFromHost(host),
      contentAuthor: opts.authorHint,
      provenance: isDesignAgencyHost ? "branding_agency_case_study" : "third_party_partner_material",
    });
  }

  if (ANALYSIS_PUBLISHERS.test(host) || /\/(analysis|brand|strategy|review|comparison|insights|blog)\//i.test(pathLow)) {
    return finalize({
      ownership: "THIRD_PARTY_ANALYSIS",
      documentPurpose: "news_or_analysis",
      type: isPdf ? "public_pdf" : "other_public",
      hostingDomain: host,
      publisher: publisherLabelFromHost(host),
      contentAuthor: opts.authorHint,
      provenance: "third_party_analysis",
    });
  }

  return finalize({
    ownership: "UNKNOWN",
    documentPurpose: "unknown",
    type: isPdf ? "public_pdf" : "other_public",
    hostingDomain: host,
    publisher: publisherLabelFromHost(host),
    contentAuthor: opts.authorHint,
    provenance: "third_party_web",
  });
}

/** Backwards-compatible wrapper used by legacy callers. */
export function classifySource(url: string, officialDomain?: string, isPdf = false): SourceType {
  return classifySourceOwnership(url, [], { isPdf, officialDomainFallback: officialDomain }).type;
}

// ---- Invalid / Dead / Non-Substantive Content Detection ----
const DEAD_TITLE_RE =
  /^(?:page\s+gone|410\s+gone|page\s+not\s+found|404\b|not\s+found|error\s+404|403\s+forbidden|access\s+denied|forbidden|just\s+a\s+moment|attention\s+required|verify\s+you\s+are\s+(?:a\s+)?human|robot\s+or\s+human|sign\s+in\s+to\s+continue|log\s+in\s+to\s+continue|this\s+page\s+(?:isn't|is\s+not)\s+available|domain\s+for\s+sale|parked\s+domain|coming\s+soon|under\s+construction|site\s+maintenance)$/i;
const DEAD_TITLE_CONTAINS_RE =
  /\b(?:page\s+gone|404\s*[-:|]?\s*(?:page\s+)?not\s+found|page\s+not\s+found|410\s+gone|access\s+denied|verify\s+you\s+are\s+(?:a\s+)?human|just\s+a\s+moment\.\.\.|domain\s+is\s+for\s+sale|this\s+domain\s+is\s+parked|captcha\s+verification)\b/i;
const DEAD_BODY_RE =
  /\b(?:this\s+page\s+(?:is\s+gone|no\s+longer\s+exists|cannot\s+be\s+found|could\s+not\s+be\s+found|isn't\s+available|has\s+been\s+removed|was\s+moved)|sorry,?\s+we\s+couldn't\s+find\s+that\s+page|error\s+404|http\s+410|the\s+requested\s+url\s+was\s+not\s+found|please\s+enable\s+javascript\s+and\s+cookies\s+to\s+continue|checking\s+(?:if\s+the\s+site\s+connection\s+is\s+secure|your\s+browser\s+before\s+accessing)|please\s+(?:sign|log)\s+in\s+to\s+(?:view|continue|access)|this\s+domain\s+(?:is\s+for\s+sale|has\s+expired|may\s+be\s+for\s+sale))\b/i;
const COOKIE_WALL_RE =
  /\b(?:we\s+use\s+cookies|accept\s+all\s+cookies|manage\s+cookie\s+preferences|privacy\s+preference\s+center|cookie\s+consent|strictly\s+necessary\s+cookies)\b/gi;

export function detectInvalidContent(input: {
  title?: string;
  text: string;
  url?: string;
  completeness?: Completeness;
}): { invalid: boolean; reason?: string } {
  const title = (input.title ?? "").trim();
  const text = (input.text ?? "").replace(/\s+/g, " ").trim();
  const isSnippet = input.completeness === "search_snippet_only";

  if (DEAD_TITLE_RE.test(title) || DEAD_TITLE_CONTAINS_RE.test(title)) {
    return { invalid: true, reason: `Dead or error page title ("${title.slice(0, 60)}")` };
  }
  if (!text || text.length < (isSnippet ? 25 : 90)) {
    return { invalid: true, reason: "Empty or insufficient extractable text" };
  }
  if (DEAD_BODY_RE.test(text) && text.length < 900) {
    return { invalid: true, reason: "Soft-404, login wall, parked domain, or error page content" };
  }
  if (!isSnippet) {
    const cookieMatches = text.match(COOKIE_WALL_RE)?.length ?? 0;
    if (cookieMatches >= 2 && text.length < 650) {
      return { invalid: true, reason: "Cookie-consent-only content without substantive evidence" };
    }
    // Navigation-only check: zero real sentences (words >= 6) or very thin menu/pipe-heavy stub
    const sentences = text
      .split(/(?<=[.!?])\s+|\n+/)
      .map((s) => s.trim())
      .filter((s) => s.split(/\s+/).length >= 6 && !/\|.*\|.*\|/.test(s));
    const totalWords = text.split(/\s+/).filter(Boolean).length;
    if ((sentences.length === 0 || (sentences.length < 2 && totalWords < 18)) && text.length < 400) {
      return { invalid: true, reason: "Navigation-only or boilerplate shell without substantive prose" };
    }
  }
  return { invalid: false };
}

export function snippetSource(
  r: SearchResult,
  targetEntitiesOrDomain?: TargetEntity[] | string,
): ResearchSource {
  const entities = Array.isArray(targetEntitiesOrDomain) ? targetEntitiesOrDomain : [];
  const fallbackDom = typeof targetEntitiesOrDomain === "string" ? targetEntitiesOrDomain : undefined;
  const cls = classifySourceOwnership(r.url, entities, {
    officialDomainFallback: fallbackDom,
    title: r.title,
    snippet: r.snippet,
  });
  return {
    id: sourceId(r.url),
    title: r.title,
    url: r.url,
    canonicalUrl: normalizeUrl(r.url),
    domain: r.domain,
    hostingDomain: cls.hostingDomain || r.domain,
    publisher: cls.publisher,
    contentAuthor: cls.contentAuthor,
    ownership: cls.ownership,
    documentPurpose: cls.documentPurpose,
    authorityTier: cls.authorityTier,
    authorityNotes: cls.authorityNotes,
    provenance: `${cls.provenance}:search_snippet`,
    type: cls.type,
    origin: "web_search",
    publishedDate: r.publishedDate,
    accessDate: r.accessDate,
    text: r.snippet,
    excerpts: [],
    extractionMethod: "search_snippet",
    extractionStatus: "partial",
    completeness: "search_snippet_only",
    contentHash: hashText(r.snippet),
  };
}

const RANK: Record<Completeness, number> = { search_snippet_only: 0, partial_page: 1, full_page: 2 };

function tokenSet(text: string): Set<string> {
  return new Set((text.toLowerCase().match(/[a-z0-9]{4,}/g) ?? []).slice(0, 260));
}

function jaccardSim(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

/**
 * Dedupes by normalized canonical URL, review-platform pagination keys, exact content hash,
 * and near-duplicate text similarity. Fuller reads replace snippets; distinct review excerpts
 * from paginated URLs merge onto one canonical review record instead of inflating source count.
 */
export class SourceStore {
  private byId = new Map<string, ResearchSource>();
  private byHash = new Map<string, string>();
  private byReviewKey = new Map<string, string>();
  private tokensById = new Map<string, Set<string>>();
  duplicateCount = 0;

  add(s: ResearchSource): ResearchSource {
    // 1. Canonical URL match
    if (this.byId.has(s.id)) {
      const cur = this.byId.get(s.id)!;
      if (RANK[s.completeness] > RANK[cur.completeness]) {
        this.byId.set(s.id, s);
        if (s.contentHash && s.completeness !== "search_snippet_only") this.byHash.set(s.contentHash, s.id);
        this.tokensById.set(s.id, tokenSet(s.text));
      } else if (cur.url !== s.url || cur.completeness === s.completeness) {
        this.duplicateCount++;
      }
      return this.byId.get(s.id)!;
    }

    // 2. Review platform pagination collapse (e.g. trustpilot.com/review/github.com?page=1 & ?page=2)
    const rKey = reviewDedupeKey(s.canonicalUrl || s.url);
    if (rKey && this.byReviewKey.has(rKey)) {
      const existingId = this.byReviewKey.get(rKey)!;
      const cur = this.byId.get(existingId);
      if (cur) {
        this.duplicateCount++;
        // Merge genuinely distinct review lines without counting paginated URLs as separate independent sources
        const curLines = new Set(cur.text.split("\n").map((l) => l.trim().toLowerCase()).filter(Boolean));
        const extraLines = s.text
          .split("\n")
          .map((l) => l.trim())
          .filter((l) => l.length >= 25 && !curLines.has(l.toLowerCase()))
          .slice(0, 6);
        const mergedText = extraLines.length ? `${cur.text}\n${extraLines.join("\n")}`.slice(0, 35_000) : cur.text;
        const upgraded =
          RANK[s.completeness] > RANK[cur.completeness]
            ? { ...s, id: existingId, text: mergedText }
            : { ...cur, text: mergedText };
        this.byId.set(existingId, upgraded);
        this.tokensById.set(existingId, tokenSet(upgraded.text));
        return upgraded;
      }
    }

    // 3. Exact content hash dedupe
    const dupHashId = s.contentHash ? this.byHash.get(s.contentHash) : undefined;
    if (dupHashId && this.byId.has(dupHashId)) {
      const cur = this.byId.get(dupHashId)!;
      this.duplicateCount++;
      if (RANK[s.completeness] > RANK[cur.completeness]) {
        const updated = { ...s, id: dupHashId };
        this.byId.set(dupHashId, updated);
        this.tokensById.set(dupHashId, tokenSet(updated.text));
      }
      return this.byId.get(dupHashId)!;
    }

    // 4. Near-duplicate text similarity dedupe for non-user-provided reads
    const tSet = tokenSet(s.text);
    if (s.origin !== "user_provided" && tSet.size >= 18) {
      for (const [existingId, existingTokens] of this.tokensById.entries()) {
        if (existingTokens.size < 18) continue;
        if (jaccardSim(tSet, existingTokens) >= 0.8) {
          const cur = this.byId.get(existingId);
          if (cur) {
            this.duplicateCount++;
            if (RANK[s.completeness] > RANK[cur.completeness]) {
              const updated = { ...s, id: existingId };
              this.byId.set(existingId, updated);
              this.tokensById.set(existingId, tSet);
            }
            return this.byId.get(existingId)!;
          }
        }
      }
    }

    this.byId.set(s.id, s);
    if (s.contentHash && s.completeness !== "search_snippet_only") this.byHash.set(s.contentHash, s.id);
    if (rKey) this.byReviewKey.set(rKey, s.id);
    this.tokensById.set(s.id, tSet);
    return s;
  }

  all() {
    return [...this.byId.values()];
  }

  drop(id: string) {
    this.byId.delete(id);
    this.tokensById.delete(id);
    for (const [k, v] of this.byHash.entries()) if (v === id) this.byHash.delete(k);
    for (const [k, v] of this.byReviewKey.entries()) if (v === id) this.byReviewKey.delete(k);
  }
}

const FIG = /(?:US\$|\$|€|£|₹|\b(?:USD|EUR|GBP|INR)\s?)\d[\d,]*(?:\.\d+)?(?:\s?(?:[kKmMbB]|million|billion))?/;
const DATE =
  /\b(?:(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.? \d{1,2},? \d{4}|\d{4}-\d{2}-\d{2}|(?:19|20)\d{2})\b/;

/** Deterministic evidence collection: sentences with figures, prices, dates, or query terms. */
export function collectEvidence(s: ResearchSource, terms: string[] = [], max = 12): Evidence[] {
  const sentences = s.text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((x) => x.trim())
    .filter((x) => x.length > 25 && x.length < 400);
  const out: Evidence[] = [];
  const seen = new Set<string>();
  for (const x of sentences) {
    const kind =
      /(?:US\$|\$|€|£|₹|USD|EUR|GBP|INR)/.test(x) && FIG.test(x)
        ? "price"
        : /\b\d[\d,.]*\s?(%|users|customers|employees|million|billion)\b/i.test(x)
          ? "figure"
          : DATE.test(x)
            ? "date"
            : terms.some((t) => t && x.toLowerCase().includes(t.toLowerCase()))
              ? "term"
              : null;
    if (!kind || seen.has(x)) continue;
    seen.add(x);
    out.push({
      sourceId: s.id,
      url: s.url,
      excerpt: x,
      kind,
      completeness: s.completeness,
      basis: "source_reported",
    });
    if (out.length >= max) break;
  }
  return out;
}
