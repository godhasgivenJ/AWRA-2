// Deterministic mode templates, entity-aware URL identification, query builder, length specs, and plan builder. Client-safe, zero network.
import {
  MODE_IDS,
  type DepthId,
  type EntityKind,
  type EntityType,
  type ModeId,
  type ObjectiveClarification,
  type Plan,
  type PlannedQuery,
  type ReportLengthId,
  type RequestInput,
  type ResearchObjective,
  type SourceOwnershipCategory,
  type TargetEntity,
  type UrlRelationshipId,
} from "./schema";

type Disc = "product" | "company" | "competitor" | "general";

export const URL_RELATIONSHIP_OPTIONS: { id: UrlRelationshipId; label: string; description: string }[] = [
  { id: "combined", label: "Combined Research", description: "Research every URL and synthesize evidence into one report without merging conflicting identities." },
  { id: "compare", label: "Compare Websites", description: "Research each target independently using consistent criteria and comparison tables." },
  { id: "primary_references", label: "Primary + References", description: "Treat the first URL as the main subject and use additional URLs as supporting references." },
];

export type ModeDef = {
  id: ModeId;
  label: string;
  disc: Disc;
  categories: string[];
  /** Grouped mode-specific objectives ordered from foundational -> comprehensive (sliced by Quick / Standard / Deep). */
  objectives: string[];
  /** Entity-anchored search templates (`{e}` = entity + parent org, `{d}` = domain, `{o}` = comparison entity/domain). */
  queries: string[];
  /** Mode-specific major report sections ordered from core -> deep-dive (sliced by Quick / Standard / Deep). */
  sections: string[];
  disclaimer?: string;
};

/** Well-known entity registry so canonical domains, official org handles, and parent companies resolve deterministically. */
const KNOWN_ENTITY_MAP: Record<
  string,
  {
    name: string;
    entityType?: EntityType;
    parent?: string;
    aliases?: string[];
    officialDomains?: string[];
    confirmedOrgAccounts?: string[];
  }
> = {
  "github.com": {
    name: "GitHub",
    entityType: "company",
    parent: "Microsoft",
    aliases: ["GitHub Inc.", "GitHub, Inc."],
    officialDomains: [
      "github.com",
      "docs.github.com",
      "brand.github.com",
      "github.blog",
      "resources.github.com",
      "support.github.com",
      "githubstatus.com",
      "skills.github.com",
      "education.github.com",
    ],
    confirmedOrgAccounts: ["github"],
  },
  "chatgpt.com": { name: "ChatGPT", entityType: "product", parent: "OpenAI", aliases: ["openai.com", "chat.openai.com"], officialDomains: ["chatgpt.com", "openai.com", "help.openai.com"] },
  "openai.com": { name: "OpenAI", entityType: "company", aliases: ["chatgpt.com"], officialDomains: ["openai.com", "platform.openai.com", "help.openai.com", "chatgpt.com"] },
  "claude.ai": { name: "Claude", entityType: "product", parent: "Anthropic", aliases: ["anthropic.com"], officialDomains: ["claude.ai", "anthropic.com", "docs.anthropic.com"] },
  "gemini.google.com": { name: "Google Gemini", entityType: "product", parent: "Google", officialDomains: ["gemini.google.com", "ai.google.dev", "deepmind.google"] },
  "gamma.app": { name: "Gamma", entityType: "company", aliases: ["gamma.app"], officialDomains: ["gamma.app", "help.gamma.app"] },
  "perplexity.ai": { name: "Perplexity AI", entityType: "company", officialDomains: ["perplexity.ai", "docs.perplexity.ai"] },
  "cursor.com": { name: "Cursor", entityType: "product", parent: "Anysphere", officialDomains: ["cursor.com", "docs.cursor.com"] },
  "linear.app": { name: "Linear", entityType: "company", officialDomains: ["linear.app"] },
  "notion.so": { name: "Notion", entityType: "company", aliases: ["notion.com"], officialDomains: ["notion.so", "notion.com"] },
  "notion.com": { name: "Notion", entityType: "company", aliases: ["notion.so"], officialDomains: ["notion.com", "notion.so"] },
  "vercel.com": { name: "Vercel", entityType: "company", officialDomains: ["vercel.com"] },
  "stripe.com": { name: "Stripe", entityType: "company", officialDomains: ["stripe.com", "docs.stripe.com"] },
  "figma.com": { name: "Figma", entityType: "company", officialDomains: ["figma.com", "help.figma.com"] },
};

const KIND_TO_ENTITY_TYPE: Record<EntityKind, EntityType> = {
  website: "company",
  person_profile: "individual",
  person_or_org_profile: "organization",
  company_profile: "company",
  repository: "software_repository",
  creator_profile: "individual",
  author_profile: "individual",
  product_listing: "marketplace_listing",
  article: "publication",
};

export function hostOf(u: string): string {
  try {
    return new URL(/^https?:\/\//i.test(u) ? u : "https://" + u).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return u.trim().toLowerCase().replace(/^https?:\/\//i, "").replace(/^www\./, "").split("/")[0] || u;
  }
}

const GITHUB_RESERVED = new Set([
  "features", "enterprise", "pricing", "about", "team", "sponsors", "explore", "topics",
  "trending", "collections", "events", "marketplace", "security", "customer-stories",
  "solutions", "resources", "login", "signup", "join", "settings", "orgs", "apps", "docs",
]);

function humanizeSlug(slug: string, stripTrailingId = false): string {
  let clean = decodeURIComponent(slug).replace(/^@+/, "").trim();
  if (stripTrailingId) {
    // Strip LinkedIn-style random trailing hex/digit hash segments (e.g. "jonathan-rony-4b82a190")
    clean = clean.replace(/-[0-9a-f]{6,}$/i, "").replace(/-\d{4,}$/, "");
  }
  const parts = clean.split(/[-_]+/).filter(Boolean);
  if (!parts.length) return clean;
  return parts.map((w) => (w.length <= 2 && /^[a-z]+$/i.test(w) ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1))).join(" ");
}

function cleanPageLabel(raw?: string, excludeHostWords: string[] = []): string {
  if (!raw) return "";
  // Extract real name from patterns like "godhasgivenJ (Jonathan Rony) · GitHub" or "Jonathan Rony | LinkedIn"
  const ghParen = /^[\w.-]+\s*\(([^()]{2,60})\)\s*(?:[·|—–-]\s*GitHub)?$/i.exec(raw.trim());
  if (ghParen?.[1]) return ghParen[1].trim();
  const seg = raw.split(/\s+[|·—–]\s+|\s+-\s+/)[0]?.trim() ?? "";
  if (seg.length < 2 || seg.length > 70) return "";
  if (/^(home|welcome|index|official|login|sign in|sign up|join|page not found|404)$/i.test(seg)) return "";
  const low = seg.toLowerCase();
  if (excludeHostWords.some((w) => low === w.toLowerCase())) return "";
  return seg;
}

export type EntityHints = {
  org?: string;
  title?: string;
  h1?: string;
  profileName?: string;
  userSubject?: string;
  description?: string;
  snippet?: string;
};

/**
 * General-purpose entity-type inference from URL, TLD, domain conventions, and scraped page metadata.
 * Never hardcodes company-specific facts; guides research objectives and search queries so non-SaaS
 * entities (ad-funded wikis, publishers, government/education/nonprofits, e-commerce, individuals)
 * receive relevant commercial, editorial, or community questions instead of irrelevant SaaS pricing prompts.
 */
export function inferEntityType(input: {
  domain: string;
  kind?: EntityKind;
  knownType?: EntityType;
  title?: string;
  description?: string;
  h1?: string;
  snippet?: string;
}): EntityType {
  if (input.kind && input.kind !== "website" && input.kind !== "company_profile") {
    return KIND_TO_ENTITY_TYPE[input.kind];
  }
  const dom = input.domain.toLowerCase().replace(/^www\./, "");
  const hay = `${dom} ${input.title ?? ""} ${input.description ?? ""} ${input.h1 ?? ""} ${input.snippet ?? ""}`.toLowerCase();

  // 1. Government & educational TLDs / institutions
  if (/(?:\.gov(?:\.[a-z]{2})?|\.mil|\.gob\.[a-z]{2})$/.test(dom) || /\b(official government|federal agency|ministry of|department of state|public sector agency)\b/.test(hay)) {
    return "government_organization";
  }
  if (/(?:\.edu(?:\.[a-z]{2})?|\.ac\.[a-z]{2})$/.test(dom) || /\b(university|college|school of|academic institution|faculty)\b/.test(hay)) {
    return "educational_institution";
  }

  // 2. Nonprofit / foundation / open-knowledge orgs
  if (
    /(?:wikipedia\.org|wikimedia\.org|mozilla\.org|archive\.org|eff\.org|redcross\.org|un\.org|who\.int)$/.test(dom) ||
    (/\.org$/.test(dom) && /\b(nonprofit|non-profit|501\(c\)|charity|foundation|open-source foundation|donate)\b/.test(hay))
  ) {
    return "nonprofit";
  }

  // 3. Advertising-funded community / wiki / user-generated media platforms
  if (
    /(?:^|\.)(?:fandom\.com|wikia\.com|wikihow\.com|youtube\.com|twitch\.tv|reddit\.com|quora\.com|imgur\.com|9gag\.com|pinterest\.com|tumblr\.com)$/.test(dom) ||
    (/\b(fan wikis?|wiki hosting|fandom|user-generated|community wikis?|ad-supported|advertising-funded|creator platform)\b/.test(hay) &&
      !/\b(saas|b2b software|cloud infrastructure|api platform)\b/.test(hay))
  ) {
    return "ad_funded_platform";
  }
  if (/\b(community forum|discussion board|q&a community|wiki network|social network)\b/.test(hay)) {
    return "community_platform";
  }

  // 4. Media publisher / news / reference encyclopedia
  if (
    /(?:^|\.)(?:britannica\.com|nytimes\.com|reuters\.com|bbc\.co\.uk|bbc\.com|theguardian\.com|theverge\.com|techcrunch\.com|bloomberg\.com|forbes\.com|wired\.com|arstechnica\.com|wsj\.com|ft\.com|economist\.com|cnn\.com|apnews\.com|npr\.org|nature\.com|sciencedirect\.com)$/.test(dom) ||
    /\b(encyclopedia|newsroom|journalism|editorial standards|daily newspaper|breaking news|magazine|media publisher|reference publication)\b/.test(hay)
  ) {
    return "media_publisher";
  }

  // 5. E-commerce / online retail / storefront
  if (
    /(?:^|\.)(?:amazon\.|ebay\.|etsy\.com|walmart\.com|target\.com|bestbuy\.com|shopify\.com|aliexpress\.com|wayfair\.com|zalando\.)/.test(dom) ||
    (/\b(add to cart|free shipping|online store|shop now|checkout|returns & refunds|ecommerce|retailer|marketplace)\b/.test(hay) &&
      !/\b(saas|developer platform|cloud hosting|api)\b/.test(hay))
  ) {
    return "ecommerce_business";
  }

  // 6. SaaS / software / AI product companies
  if (
    input.knownType === "product" ||
    /(?:^|\.)(?:github\.com|gitlab\.com|stripe\.com|linear\.app|notion\.so|notion\.com|figma\.com|vercel\.com|gamma\.app|cursor\.com|openai\.com|chatgpt\.com|claude\.ai|perplexity\.ai|atlassian\.com|slack\.com|asana\.com|hubspot\.com|salesforce\.com|datadoghq\.com|supabase\.com)$/.test(dom) ||
    /\b(saas|per seat|per user\/month|free tier|enterprise plan|sso|saml|soc 2|api keys?|developer platform|workspace|cloud software)\b/.test(hay)
  ) {
    return "saas_company";
  }

  return input.knownType ?? "company";
}

export function entityTypeLabel(t: EntityType): string {
  const labels: Record<EntityType, string> = {
    company: "Company / Commercial Website",
    saas_company: "SaaS / Software Platform",
    ad_funded_platform: "Advertising-Funded Community / Media Platform",
    community_platform: "Community / User-Generated Platform",
    ecommerce_business: "E-Commerce / Retail Business",
    government_organization: "Government Organization",
    educational_institution: "Educational Institution",
    media_publisher: "Media / Reference Publisher",
    nonprofit: "Nonprofit / Public-Interest Organization",
    product: "Software / Digital Product",
    individual: "Individual / Public Profile",
    organization: "Organization",
    software_repository: "Software Repository",
    publication: "Article / Publication",
    marketplace_listing: "Marketplace Listing",
  };
  return labels[t] ?? "Website / Organization";
}

/**
 * Deterministic, path-aware target entity identification.
 * Distinguishes the actual researched subject (person, developer, repository, company profile, creator,
 * product listing, article) from the hosting platform (GitHub, LinkedIn, YouTube, Medium, Amazon, etc.).
 * Never substitutes the hosting platform as the research target.
 */
export function resolveEntityInfo(
  urlOrHost: string,
  discoveredOrg?: string,
  discoveredTitle?: string,
  extraHints?: Omit<EntityHints, "org" | "title">,
): TargetEntity {
  const normalizedUrl = /^https?:\/\//i.test(urlOrHost.trim()) ? urlOrHost.trim() : `https://${urlOrHost.trim()}`;
  let parsed: URL | null = null;
  try {
    parsed = new URL(normalizedUrl);
  } catch {
    parsed = null;
  }
  const domain = parsed ? parsed.hostname.toLowerCase().replace(/^www\./, "") : hostOf(urlOrHost);
  const pathSegments = parsed ? parsed.pathname.split("/").filter(Boolean) : [];
  const lowSegs = pathSegments.map((s) => s.toLowerCase());
  const userSubject = extraHints?.userSubject?.trim() || "";

  const finishPlatform = (opts: {
    name: string;
    kind: EntityKind;
    entityType?: EntityType;
    hostPlatform: string;
    handle?: string;
    scopedPathPrefix?: string;
    excludedPlatformTerms: string[];
    ambiguous?: boolean;
    extraTerms?: string[];
  }): TargetEntity => {
    const resolvedName = userSubject || opts.name;
    const handle = opts.handle;
    const distinctHandle = handle && handle.toLowerCase() !== resolvedName.toLowerCase() ? handle : undefined;
    const anchorParts = [`"${resolvedName}"`];
    if (distinctHandle) anchorParts.push(`"${distinctHandle}"`);
    const queryAnchor = anchorParts.join(" ");
    const rawTerms = [
      resolvedName.toLowerCase(),
      ...(distinctHandle ? [distinctHandle.toLowerCase()] : []),
      ...(opts.extraTerms ?? []).map((t) => t.toLowerCase()),
    ].filter((t) => t.length >= 2 && !opts.excludedPlatformTerms.includes(t));

    return {
      url: parsed ? parsed.toString() : normalizedUrl,
      domain,
      name: resolvedName,
      kind: opts.kind,
      entityType: opts.entityType ?? KIND_TO_ENTITY_TYPE[opts.kind],
      isPlatformHosted: true,
      hostPlatform: opts.hostPlatform,
      handle,
      aliases: distinctHandle ? [distinctHandle] : [],
      officialDomains: [],
      confirmedOrgAccounts: handle ? [handle.toLowerCase()] : [],
      profileIdentifiers: [
        ...(handle ? [`${opts.hostPlatform.toLowerCase()}:${handle}`] : []),
        ...(opts.scopedPathPrefix ? [`${domain}${opts.scopedPathPrefix}`] : []),
      ],
      scopedPathPrefix: opts.scopedPathPrefix,
      ambiguous: opts.ambiguous,
      queryAnchor,
      terms: [...new Set(rawTerms)],
      excludedPlatformTerms: [...new Set(opts.excludedPlatformTerms.map((t) => t.toLowerCase()))],
    };
  };

  // 1. GitHub: github.com/orgs/{org}, github.com/{user}, or github.com/{owner}/{repo}
  // Note: github.com/ (root) or reserved GitHub company paths (/about, /pricing, /features, etc.) fall through to GitHub company entity.
  if (domain === "github.com" && lowSegs[0] === "orgs" && pathSegments[1]) {
    const org = pathSegments[1];
    const excl = ["github", "github.com", "github enterprise", "github copilot"];
    return finishPlatform({
      name: org,
      kind: "company_profile",
      entityType: "organization",
      hostPlatform: "GitHub",
      handle: org,
      scopedPathPrefix: `/${org}`,
      excludedPlatformTerms: excl,
      extraTerms: [org],
    });
  }
  if (domain === "github.com" && pathSegments.length >= 1 && !GITHUB_RESERVED.has(lowSegs[0])) {
    const owner = pathSegments[0];
    const excl = ["github", "github.com", "github enterprise", "github copilot"];
    if (pathSegments.length >= 2 && !["repositories", "projects", "packages", "stars", "followers", "following"].includes(lowSegs[1])) {
      const repo = pathSegments[1];
      const fullRepo = `${owner}/${repo}`;
      const pageLabel = cleanPageLabel(extraHints?.h1 || discoveredTitle, excl);
      return finishPlatform({
        name: fullRepo,
        kind: "repository",
        hostPlatform: "GitHub",
        handle: owner,
        scopedPathPrefix: `/${owner}/${repo}`,
        excludedPlatformTerms: excl,
        extraTerms: [repo, owner, fullRepo, ...(pageLabel ? [pageLabel] : [])],
      });
    }
    const profileLabel =
      cleanPageLabel(extraHints?.profileName, excl) ||
      cleanPageLabel(discoveredTitle, excl) ||
      cleanPageLabel(extraHints?.h1, excl);
    const displayName = profileLabel && profileLabel.toLowerCase() !== owner.toLowerCase() ? profileLabel : owner;
    return finishPlatform({
      name: displayName,
      kind: "person_or_org_profile",
      hostPlatform: "GitHub",
      handle: owner,
      scopedPathPrefix: `/${owner}`,
      excludedPlatformTerms: excl,
      ambiguous: !profileLabel,
      extraTerms: [owner, displayName, ...(profileLabel ? [profileLabel] : [])],
    });
  }

  // 2. LinkedIn: linkedin.com/in/{slug} or linkedin.com/company/{slug}
  if (domain === "linkedin.com" && pathSegments.length >= 2) {
    const excl = ["linkedin", "linkedin.com", "linkedin corporation"];
    if (lowSegs[0] === "in") {
      const slug = pathSegments[1];
      const humanized = humanizeSlug(slug, true);
      const pageLabel = cleanPageLabel(extraHints?.profileName || discoveredTitle || extraHints?.h1, excl);
      const displayName = pageLabel || humanized;
      return finishPlatform({
        name: displayName,
        kind: "person_profile",
        hostPlatform: "LinkedIn",
        handle: slug,
        scopedPathPrefix: `/in/${slug}`,
        excludedPlatformTerms: excl,
        extraTerms: [displayName, humanized, slug],
      });
    }
    if (lowSegs[0] === "company" || lowSegs[0] === "school") {
      const slug = pathSegments[1];
      const humanized = humanizeSlug(slug, false);
      const pageLabel = cleanPageLabel(discoveredTitle || extraHints?.h1, excl);
      return finishPlatform({
        name: pageLabel || humanized,
        kind: "company_profile",
        hostPlatform: "LinkedIn",
        handle: slug,
        scopedPathPrefix: `/${lowSegs[0]}/${slug}`,
        excludedPlatformTerms: excl,
        extraTerms: [pageLabel || humanized, humanized, slug],
      });
    }
  }

  // 3. YouTube: youtube.com/@handle, /c/name, /channel/id, /user/name
  if ((domain === "youtube.com" || domain === "m.youtube.com") && pathSegments.length >= 1) {
    const excl = ["youtube", "youtube.com", "google"];
    if (pathSegments[0].startsWith("@") || (["c", "channel", "user"].includes(lowSegs[0]) && pathSegments[1])) {
      const handle = pathSegments[0].startsWith("@") ? pathSegments[0].slice(1) : pathSegments[1];
      const prefix = pathSegments[0].startsWith("@") ? `/${pathSegments[0]}` : `/${pathSegments[0]}/${pathSegments[1]}`;
      const pageLabel = cleanPageLabel(extraHints?.profileName || discoveredTitle || extraHints?.h1, excl);
      return finishPlatform({
        name: pageLabel || humanizeSlug(handle),
        kind: "creator_profile",
        hostPlatform: "YouTube",
        handle,
        scopedPathPrefix: prefix,
        excludedPlatformTerms: excl,
        extraTerms: [handle, pageLabel || humanizeSlug(handle)],
      });
    }
  }

  // 4. Medium: medium.com/@author or medium.com/publication/article-slug
  if (domain === "medium.com" && pathSegments.length >= 1) {
    const excl = ["medium", "medium.com"];
    if (pathSegments[0].startsWith("@")) {
      const handle = pathSegments[0].slice(1);
      if (pathSegments.length >= 2) {
        const artName = cleanPageLabel(extraHints?.h1 || discoveredTitle, excl) || humanizeSlug(pathSegments[1], true);
        return finishPlatform({
          name: artName,
          kind: "article",
          hostPlatform: "Medium",
          handle,
          scopedPathPrefix: `/${pathSegments[0]}/${pathSegments[1]}`,
          excludedPlatformTerms: excl,
          extraTerms: [artName, handle],
        });
      }
      const pageLabel = cleanPageLabel(extraHints?.profileName || discoveredTitle || extraHints?.h1, excl);
      return finishPlatform({
        name: pageLabel || humanizeSlug(handle),
        kind: "author_profile",
        hostPlatform: "Medium",
        handle,
        scopedPathPrefix: `/${pathSegments[0]}`,
        excludedPlatformTerms: excl,
        extraTerms: [handle, pageLabel || humanizeSlug(handle)],
      });
    }
  }

  // 5. X / Twitter, GitLab, HuggingFace, Dev.to, npm, PyPI
  if ((domain === "x.com" || domain === "twitter.com") && pathSegments.length === 1 && !["home", "explore", "search", "login", "i"].includes(lowSegs[0])) {
    const handle = pathSegments[0].replace(/^@/, "");
    const excl = ["x.com", "twitter", "twitter.com"];
    const pageLabel = cleanPageLabel(extraHints?.profileName || discoveredTitle, excl);
    return finishPlatform({
      name: pageLabel || handle,
      kind: "person_or_org_profile",
      hostPlatform: "X",
      handle,
      scopedPathPrefix: `/${handle}`,
      excludedPlatformTerms: excl,
      ambiguous: !pageLabel,
      extraTerms: [handle, ...(pageLabel ? [pageLabel] : [])],
    });
  }

  if ((domain === "gitlab.com" || domain === "huggingface.co") && pathSegments.length >= 1 && !["explore", "pricing", "docs", "models", "datasets", "spaces"].includes(lowSegs[0])) {
    const hostPlatform = domain === "gitlab.com" ? "GitLab" : "Hugging Face";
    const excl = [hostPlatform.toLowerCase(), domain];
    const owner = pathSegments[0];
    if (pathSegments.length >= 2) {
      const repo = pathSegments[1];
      return finishPlatform({
        name: `${owner}/${repo}`,
        kind: "repository",
        hostPlatform,
        handle: owner,
        scopedPathPrefix: `/${owner}/${repo}`,
        excludedPlatformTerms: excl,
        extraTerms: [repo, owner, `${owner}/${repo}`],
      });
    }
    return finishPlatform({
      name: cleanPageLabel(extraHints?.profileName || discoveredTitle, excl) || owner,
      kind: "person_or_org_profile",
      hostPlatform,
      handle: owner,
      scopedPathPrefix: `/${owner}`,
      excludedPlatformTerms: excl,
      ambiguous: !extraHints?.profileName,
      extraTerms: [owner],
    });
  }

  // 5b. Reddit communities (reddit.com/r/{subreddit}) & Notion-hosted publications (*.notion.site)
  if (domain === "reddit.com" && lowSegs[0] === "r" && pathSegments[1]) {
    const sub = pathSegments[1];
    return finishPlatform({
      name: `r/${sub}`,
      kind: "company_profile",
      entityType: "community_platform",
      hostPlatform: "Reddit",
      handle: sub,
      scopedPathPrefix: `/r/${sub}`,
      excludedPlatformTerms: ["reddit", "reddit.com"],
      extraTerms: [sub, `r/${sub}`],
    });
  }
  if (domain.endsWith(".notion.site")) {
    const pubStem = domain.replace(/\.notion\.site$/, "");
    const pageLabel = cleanPageLabel(extraHints?.h1 || discoveredTitle, ["notion", "notion.site"]) || humanizeSlug(pubStem);
    return finishPlatform({
      name: pageLabel,
      kind: "article",
      entityType: "publication",
      hostPlatform: "Notion",
      handle: pubStem,
      scopedPathPrefix: parsed?.pathname && parsed.pathname !== "/" ? parsed.pathname : undefined,
      excludedPlatformTerms: ["notion", "notion.so", "notion.site"],
      extraTerms: [pageLabel, pubStem],
    });
  }

  // 6. Product listing URLs on marketplaces / review directories
  const isProductMarketplace =
    (/^amazon\./.test(domain) && /\/(dp|gp\/product)\//i.test(parsed?.pathname ?? "")) ||
    (domain === "producthunt.com" && ["posts", "products"].includes(lowSegs[0] ?? "")) ||
    (domain === "g2.com" && lowSegs[0] === "products" && pathSegments[1]) ||
    (domain === "apps.apple.com" && pathSegments.includes("app")) ||
    (domain === "play.google.com" && lowSegs[0] === "store" && lowSegs[1] === "apps");
  if (isProductMarketplace) {
    const platformLabel = domain.split(".")[0];
    const excl = [platformLabel, domain];
    const slugSeg =
      domain === "producthunt.com" || domain === "g2.com"
        ? pathSegments[1]
        : /^amazon\./.test(domain) && pathSegments[0] !== "dp" && pathSegments[0] !== "gp"
          ? pathSegments[0]
          : pathSegments[pathSegments.length - 1];
    const prodName = cleanPageLabel(extraHints?.h1 || discoveredTitle, excl) || humanizeSlug(slugSeg || domain);
    return finishPlatform({
      name: prodName,
      kind: "product_listing",
      hostPlatform: platformLabel[0].toUpperCase() + platformLabel.slice(1),
      scopedPathPrefix: parsed?.pathname,
      excludedPlatformTerms: excl,
      extraTerms: [prodName],
    });
  }

  // 7. Article URLs on publications / blogs / Substack
  const isArticlePath =
    (domain.endsWith(".substack.com") && lowSegs[0] === "p" && pathSegments[1]) ||
    (pathSegments.length >= 2 && ["article", "articles", "blog", "post", "posts", "news", "story"].includes(lowSegs[0]) && pathSegments[pathSegments.length - 1].length >= 8);
  if (isArticlePath && !KNOWN_ENTITY_MAP[domain]) {
    const pubStem = domain.split(".")[0];
    const slugSeg = pathSegments[pathSegments.length - 1];
    const artName = cleanPageLabel(extraHints?.h1 || discoveredTitle, [pubStem, domain]) || humanizeSlug(slugSeg, true);
    return {
      url: parsed ? parsed.toString() : normalizedUrl,
      domain,
      name: userSubject || artName,
      kind: "article",
      entityType: "publication",
      isPlatformHosted: true,
      hostPlatform: pubStem[0].toUpperCase() + pubStem.slice(1),
      aliases: [],
      officialDomains: [],
      confirmedOrgAccounts: [],
      profileIdentifiers: parsed?.pathname ? [`${domain}${parsed.pathname}`] : [],
      scopedPathPrefix: parsed?.pathname,
      queryAnchor: `"${userSubject || artName}"`,
      terms: [...new Set([(userSubject || artName).toLowerCase(), artName.toLowerCase()])],
      excludedPlatformTerms: [pubStem.toLowerCase(), domain],
    };
  }

  // 8. Standard known or independent website / company domain
  const known = KNOWN_ENTITY_MAP[domain];
  if (known) {
    const name = userSubject || known.name;
    // Keep anchor focused on the target company itself when the domain IS the primary entity (e.g. GitHub)
    const queryAnchor =
      known.parent && known.entityType === "product" && !userSubject
        ? `"${known.parent}" "${name}"`
        : `"${name}"`;
    const terms = [name, domain, ...(known.aliases ?? []), ...(known.entityType === "product" && known.parent ? [known.parent] : [])]
      .map((x) => x.toLowerCase());
    const inferredType = inferEntityType({
      domain,
      kind: "website",
      knownType: known.entityType ?? "company",
      title: discoveredTitle,
      description: extraHints?.description,
      h1: extraHints?.h1,
      snippet: extraHints?.snippet,
    });
    return {
      url: parsed ? parsed.toString() : normalizedUrl,
      domain,
      name,
      kind: "website",
      entityType: known.entityType === "product" ? "product" : inferredType,
      isPlatformHosted: false,
      parent: known.parent,
      parentCompany: known.parent,
      aliases: known.aliases ?? [],
      officialDomains: known.officialDomains ?? [domain],
      confirmedOrgAccounts: known.confirmedOrgAccounts ?? [],
      profileIdentifiers: [],
      queryAnchor,
      terms: [...new Set(terms)],
      excludedPlatformTerms: [],
    };
  }

  const parts = domain.split(".");
  const stem = parts.length >= 3 && !["co", "com", "org", "gov", "edu"].includes(parts[parts.length - 2])
    ? parts[parts.length - 2]
    : parts[0] || domain;
  const fallbackName = stem
    .split(/[-_]+/)
    .filter(Boolean)
    .map((w) => (w.length <= 3 ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1)))
    .join(" ");

  const name = userSubject || cleanPageLabel(discoveredTitle) || fallbackName || domain;
  const org = cleanPageLabel(discoveredOrg);
  const parent = org && org.toLowerCase() !== name.toLowerCase() ? org : undefined;
  const queryAnchor = parent ? `"${parent}" "${name}" (${domain})` : `"${name}" (${domain})`;
  const terms = [...new Set([name.toLowerCase(), stem.toLowerCase(), domain, ...(parent ? [parent.toLowerCase()] : [])])];
  const inferredType = inferEntityType({
    domain,
    kind: "website",
    title: discoveredTitle,
    description: extraHints?.description,
    h1: extraHints?.h1,
    snippet: extraHints?.snippet,
  });
  return {
    url: parsed ? parsed.toString() : normalizedUrl,
    domain,
    name,
    kind: "website",
    entityType: inferredType,
    isPlatformHosted: false,
    parent,
    parentCompany: parent,
    aliases: [],
    officialDomains: [domain],
    confirmedOrgAccounts: [],
    profileIdentifiers: [],
    queryAnchor,
    terms,
    excludedPlatformTerms: [],
  };
}

/** Suggests Personal / Professional Profile mode when submitted URLs look like personal public profiles. */
export function detectProfileSuggestion(
  urls: string[],
  currentMode: ModeId,
): { id: ModeId; label: string; reason: string } | undefined {
  if (currentMode === "personal_profile") return undefined;
  const entities = urls.filter((u) => u.trim()).map((u) => resolveEntityInfo(u));
  const profileKinds: EntityKind[] = ["person_profile", "person_or_org_profile", "creator_profile", "author_profile"];
  const profileCount = entities.filter((e) => profileKinds.includes(e.kind)).length;
  if (profileCount === 0 || profileCount < Math.ceil(entities.length / 2)) return undefined;
  const isCommercialMode = ["business_model", "company_profile", "product_pricing", "competitor"].includes(currentMode);
  return {
    id: "personal_profile",
    label: "Personal / Professional Profile",
    reason: isCommercialMode
      ? "Submitted URLs appear to be personal public profiles rather than a company website. Switch to Personal / Professional Profile for accurate public profile research."
      : "Submitted URLs appear to be personal public profiles. Personal / Professional Profile focuses on public work experience, skills, projects, and repositories.",
  };
}

export const MODE_DEFS: ModeDef[] = [
  {
    id: "website_summary",
    label: "Website Summary",
    disc: "general",
    categories: ["about", "products", "features", "pricing", "docs", "news"],
    objectives: [
      "Entity & Purpose: Primary organization identity, domain ownership, and core mission",
      "Entity & Purpose: Core problem solved and primary value proposition",
      "Offerings: Flagship products, services, or platform modules",
      "Offerings: Supported workflows and primary user journeys",
      "Audience: Target customer segments, roles, and organization sizes",
      "Capabilities: Standout functional features and technical capabilities",
      "Commercial: Publicly listed pricing tiers, free plan availability, and billing model",
      "Ecosystem: Integrations, APIs, platforms, and supported devices",
      "Trust & Proof: Named customers, usage metrics, security or compliance disclosures",
      "Takeaways: Key documented strengths, constraints, and notable differentiators",
      "Entity & Purpose: Company background, founding context, and headquarters when stated",
      "Offerings: Secondary tools, add-ons, templates, or marketplace assets",
      "Capabilities: AI, automation, or data-processing capabilities and stated guardrails",
      "Commercial: Usage limits, seat structures, enterprise custom pricing indicators",
      "Support & Docs: Documentation depth, onboarding resources, and support channels",
      "Recent Activity: Product launches, changelogs, or dated announcements",
      "Positioning: How the website frames itself against legacy or alternative approaches",
      "Trust & Proof: Published terms, privacy posture, and data-handling statements",
      "Ecosystem: Partner ecosystem, SDKs, or import/export compatibility",
      "Limitations: Feature gating, platform dependencies, or undisclosed details",
      "Market Context: Independent third-party descriptions and public reception",
      "Synthesis: Overall maturity and strategic focus indicated by public evidence",
    ],
    queries: [
      "{e} official overview products value proposition",
      "{e} features capabilities pricing plans",
      "{e} independent review strengths limitations",
      "{e} target customers use cases alternatives",
      "{e} latest product updates announcements",
    ],
    sections: [
      "Website and Entity Overview",
      "Core Offerings and Value Proposition",
      "Main Capabilities and User Workflow",
      "Target Audience and Use Cases",
      "Pricing and Access Model",
      "Key Strengths and Limitations",
      "Product Ecosystem and Integrations",
      "Trust Signals and Customer Proof",
      "Documentation and Onboarding Experience",
      "Independent Market Reception",
      "Recent Product Developments",
      "Positioning Relative to Alternatives",
      "Operational and Technical Constraints",
      "Strategic Assessment",
    ],
  },
  {
    id: "company_profile",
    label: "Company Profile",
    disc: "company",
    categories: ["about", "news", "products", "services", "pricing", "case_studies", "legal"],
    objectives: [
      "Company identity, founding history, leadership, and headquarters",
      "Core products, services, and platform ecosystem",
      "Main capabilities, workflows, and underlying technology",
      "Target audience, customer segments, and notable case studies",
      "Business model and primary revenue streams",
      "Pricing structure, subscription plans, and enterprise terms",
      "Market positioning and stated mission",
      "Direct competitors and competitive differentiation",
      "Recent announcements, product launches, and corporate developments",
      "Key strengths, weaknesses, and operational or market risks",
      "Funding rounds, named investors, and valuation when publicly available",
      "Strategic partnerships, channel alliances, and integrations",
      "Geographic presence and international reach",
      "Governance, security, compliance, and trust disclosures",
      "Customer perception and independent third-party reviews",
      "Unit economics, expansion levers, and retention signals",
      "Roadmap themes and future strategic direction",
      "Publicly documented controversies, constraints, or information gaps",
    ],
    queries: [
      "{e} company profile founders leadership headquarters history",
      "{e} funding valuation revenue business model investors",
      "{e} products services pricing enterprise customers",
      "{e} partnerships competitors market positioning",
      "{e} latest news announcements strategic developments",
    ],
    sections: [
      "Company Overview",
      "Founders and History",
      "Ownership and Leadership",
      "Products and Services",
      "Business Model",
      "Market Presence",
      "Competitors",
      "Recent Developments",
      "Conclusion",
      "Funding, Scale, and Customer Traction",
      "Governance, Trust, and Compliance Disclosures",
    ],
  },
  {
    id: "personal_profile",
    label: "Personal / Professional Profile",
    disc: "general",
    categories: ["about", "products", "docs", "news"],
    objectives: [
      "Public professional identity, name, and verified public profile handles",
      "Professional headline, summary bio, and stated specialization",
      "Publicly listed technical and professional skills",
      "Public work experience, roles, and affiliated organizations",
      "Public education background, degrees, and certifications when listed",
      "Public software repositories, primary programming languages, and open-source activity",
      "Published projects, demos, applications, and portfolio highlights",
      "Technical contributions, notable releases, or engineering focus areas",
      "Public professional achievements, awards, talks, or publications",
      "Publicly documented professional interests and communities",
      "Available public links, personal website, and cross-referenced profiles",
      "Profile accessibility, identity corroboration across URLs, and documented gaps",
    ],
    queries: [
      "{e} developer profile projects portfolio",
      "{e} software repositories github open source contributions",
      "{e} work experience education skills public profile",
      "{e} published projects talks articles achievements",
      "{e} professional links website background",
    ],
    sections: [
      "Public Professional Identity and Headline",
      "Publicly Listed Skills and Technical Focus",
      "Work Experience and Education",
      "Public Software Repositories and Projects",
      "Technical Contributions and Portfolio",
      "Public Achievements and Documented Interests",
      "Available Public Links and Profile Verification",
      "Access Limitations and Missing Public Information",
    ],
    disclaimer:
      "Public professional information only: never invent personal facts, never infer private or sensitive attributes, and never merge two profiles as the same individual unless public evidence explicitly links them. Clearly disclose any inaccessible or ambiguous profiles.",
  },
  {
    id: "product_pricing",
    label: "Product & Pricing Analysis",
    disc: "product",
    categories: ["products", "features", "pricing", "docs", "faq", "changelog"],
    objectives: [
      "Product Scope: Core product definition, primary jobs-to-be-done, and platform form factors",
      "Capabilities: Flagship features, functional modules, and standout capabilities",
      "Workflow: End-to-end user workflow from onboarding/input to output/delivery",
      "Pricing Structure: Complete breakdown of free and paid plan tiers",
      "Pricing Mechanics: Exact monthly vs annual prices, currency, and per-seat/usage units",
      "Plan Gating: Feature differences, quotas, credits, and rate limits across tiers",
      "Target Customers: Ideal customer profiles mapped to each pricing tier",
      "Constraints: Documented product limitations, export/API caps, and technical trade-offs",
      "Commercial Terms: Free trials, freemium credits, overage billing, and refund policies",
      "Enterprise: Enterprise tier scope (SSO/SAML, RBAC, SLA, custom security, dedicated support)",
      "Integrations: Native integrations, import/export formats, SDKs, and API access",
      "Add-ons: Paid add-ons, AI credit packs, usage multipliers, or seat types",
      "Value Delivery: Time-to-value, templates, automation, and collaboration features",
      "Security & Data: Data privacy controls, model-training opt-out, and compliance posture by plan",
      "Evolution: Recent feature releases, changelog velocity, and pricing updates",
      "Alternatives: Comparable competing products and alternative pricing benchmarks",
      "Strengths: Evidence-backed product and packaging strengths",
      "Weaknesses: Friction points, missing capabilities, and buyer complaints in reviews",
      "Cost Scenarios: Estimated cost implications for solo, team, and scaling deployments",
      "Documentation: Clarity of public pricing disclosures vs sales-gated details",
      "Platform Support: Web, desktop, mobile, browser extension, and offline support",
      "Ecosystem Lock-in: Data portability, export fidelity, and switching costs",
    ],
    queries: [
      "{e} pricing plans tiers monthly annual cost credits limits",
      "{e} product features workflow capabilities documentation",
      "{e} user reviews pros cons limitations complaints",
      "{e} enterprise pricing SSO API limits security",
      "{e} vs competitors pricing comparison alternatives",
    ],
    sections: [
      "Product Overview",
      "Target Users",
      "Features and Capabilities",
      "Pricing and Commercial Model",
      "Use Cases",
      "Strengths",
      "Limitations",
      "Alternatives",
      "Overall Assessment",
      "Enterprise Controls, Security, and Add-Ons",
      "Integrations, APIs, and Export Fidelity",
      "Recent Feature Releases and Trajectory",
    ],
  },
  {
    id: "competitor",
    label: "Competitor Research",
    disc: "competitor",
    categories: ["features", "pricing", "positioning", "products", "case_studies", "docs"],
    objectives: [
      "Subject Baseline: Target product's core category, ICP, and primary value proposition",
      "Direct Competitors: Named direct competitors serving the same buyer and workflow",
      "Adjacent Alternatives: Indirect, open-source, or suite-bundled substitutes",
      "Feature Parity: Core capability comparison across primary workflows",
      "Differentiators: Signature capabilities unique to the target vs competitors",
      "Pricing Comparison: Entry price, mid-tier team pricing, and billing unit differences",
      "Free Tier Comparison: Generosity and constraints of free plans/trials across rivals",
      "Target Segment Split: Which customer segments favor the target vs specific rivals",
      "Positioning Claims: Official comparison pages, 'vs' claims, and migration pitches",
      "Ecosystem & Integrations: Breadth of integrations, APIs, and ecosystem lock-in",
      "UX & Onboarding: Ease of adoption, self-serve motion vs enterprise sales motion",
      "Performance & Scale: Documented scale, reliability, or technical architecture differences",
      "Enterprise Readiness: Compliance, governance, and admin controls vs competitors",
      "Customer Sentiment: Independent review comparisons and switching reasons",
      "Competitive Moats: Defensibility (distribution, proprietary tech, network effects, brand)",
      "Vulnerabilities: Feature gaps or pricing pressure exploited by rivals",
      "Market Momentum: Recent competitive launches and category convergence",
      "Channel Strategy: PLG, marketplace, developer, or partner distribution differences",
      "Pricing Transparency: Public self-serve pricing vs opaque enterprise quotes",
      "Strategic White Space: Underserved workflows or segments in the competitive set",
      "Threats: Bundling threats from incumbent platforms",
      "Summary Matrix: Structured multi-criteria trade-off assessment",
    ],
    queries: [
      "{e} top competitors alternatives market category",
      "{e} vs competitors feature comparison differences",
      "{e} vs alternatives pricing plans comparison",
      "{e} customer reviews switching pros cons vs competitors",
      "{e} market positioning competitive advantage differentiation",
    ],
    sections: [
      "Market Context",
      "Relevant Competitors",
      "Product Comparisons",
      "Pricing Comparisons",
      "Positioning",
      "Differentiation",
      "Competitive Advantages",
      "Competitive Risks",
      "Ecosystem, API, and Integration Breadth",
      "Customer Sentiment and Switching Drivers",
      "Strategic White-Space Opportunities",
    ],
  },
  {
    id: "comparison",
    label: "Website Comparison",
    disc: "competitor",
    categories: ["features", "pricing", "products", "docs", "case_studies", "security"],
    objectives: [
      "Entity Overview: Identity, ownership, and primary focus of each compared website",
      "Core Offerings: Product scope and flagship modules side by side",
      "Target Audience: Primary personas, team sizes, and industry focus for each",
      "Feature Matrix: Functional capabilities compared across identical criteria",
      "Workflow & UX: Onboarding model, collaboration, and day-to-day workflow differences",
      "Pricing Tiers: Free, entry, team, and enterprise plan structures compared",
      "Billing Cadence: Monthly vs annual pricing, seat minimums, and usage/credit rules",
      "Limits & Quotas: Storage, API, credit, or export restrictions per tier",
      "Integrations & Ecosystem: Third-party integrations, APIs, and extensibility",
      "Technical & Platform: Supported platforms, deployment options, and performance claims",
      "Security & Governance: Authentication, compliance certifications, and data privacy",
      "Documentation & Support: Help centers, developer docs, SLAs, and community support",
      "Customer Proof: Published case studies, named logos, and adoption indicators",
      "Positioning & Messaging: How each website frames its core differentiation",
      "Independent Perception: Third-party reviews, strengths, and recurring criticisms",
      "Data Portability: Import/export formats and switching friction between the platforms",
      "Recent Velocity: Recent product updates and roadmap momentum",
      "Transparency: Completeness of public pricing, policies, and technical documentation",
      "Strengths by Entity: Evidence-backed advantages of each website",
      "Limitations by Entity: Documented drawbacks and missing information per website",
      "Use-Case Fit: Scenarios where each platform is structurally better aligned",
      "Disagreements: Conflicting claims between official pages and external sources",
    ],
    queries: [
      "{e} vs {o} product features comparison",
      "{e} vs {o} pricing plans limits billing",
      "{e} {o} independent review pros cons differences",
      "{e} integrations security enterprise capabilities",
      "{o} integrations security enterprise capabilities",
    ],
    sections: [
      "Compared Entities Overview",
      "Core Offerings and Scope Comparison",
      "Feature and Capability Matrix",
      "Workflow, Onboarding, and Usability Comparison",
      "Pricing, Billing, and Plan Limits Comparison",
      "Target Audience and Segment Fit",
      "Integrations, APIs, and Ecosystem",
      "Security, Privacy, and Enterprise Governance",
      "Documentation, Support, and Transparency",
      "Independent Reviews and Market Perception",
      "Documented Strengths and Limitations by Website",
      "Scenario-Based Fit Summary",
    ],
  },
  {
    id: "business_model",
    label: "Business Model Analysis",
    disc: "company",
    categories: ["pricing", "products", "about", "case_studies", "services", "news"],
    objectives: [
      "Value Creation: Core customer problem solved and quantified value proposition",
      "Offerings Architecture: Software, platform, marketplace, API, or service mix",
      "Monetization: Primary and secondary revenue streams",
      "Pricing Model: Subscription, seat-based, usage/credit-based, transaction, or hybrid model",
      "Tier Architecture: Free-to-paid conversion funnel and plan upgrade triggers",
      "Customer Segments: Consumer, prosumer, SMB, mid-market, and enterprise segmentation",
      "Go-To-Market Motion: Product-led growth (self-serve) vs sales-led enterprise motion",
      "Distribution Channels: Direct web, app stores, marketplaces, APIs, and resellers",
      "Expansion Mechanics: Seat expansion, usage scaling, add-on packs, and tier upsells",
      "Retention & Lock-in: Workflow embedding, collaboration loops, data gravity, and switching costs",
      "Unit Economics Signals: Compute/AI cost gating, credit limits, and margin-protection rules",
      "Enterprise Monetization: Custom contracts, committed spend, compliance/SSO upsells",
      "Partner & Ecosystem Role: Developer ecosystem, affiliate/referral, or platform rev-share",
      "Customer Acquisition: Free tools, viral sharing loops, templates, content, or community",
      "Capital & Scale: Known funding, revenue scale, or customer count context",
      "Cost Structure Indicators: Infrastructure, AI inference, R&D, or support commitments",
      "Competitive Pricing Pressure: Commoditization risks and rival pricing models",
      "Geographic & Currency Reach: Regional pricing, multi-currency, or global distribution",
      "Policy & Contracting: Billing cadence incentives (annual discounts), trials, and lock-in terms",
      "Model Strengths: Structural advantages of the monetization and GTM design",
      "Model Fragilities: Churn vectors, freemium cannibalization, or inference cost exposure",
      "Evolution: Shifts in pricing, packaging, or upmarket expansion over time",
    ],
    queries: [
      "{e} business model revenue streams monetization strategy",
      "{e} pricing tiers unit economics enterprise sales PLG",
      "{e} customer segments distribution channels partnerships",
      "{e} funding revenue growth customer metrics",
      "{e} competitive pressure pricing changes analysis",
    ],
    sections: [
      "Executive Value Proposition and Core Offering",
      "Revenue Streams and Monetization Mechanics",
      "Pricing Architecture and Packaging Strategy",
      "Free-to-Paid Funnel and Expansion Levers",
      "Customer Segments and Ideal Buyer Profiles",
      "Go-To-Market Motion and Distribution Channels",
      "Retention Loops, Network Effects, and Switching Costs",
      "Cost Structure and Unit-Economic Indicators",
      "Partnerships and Ecosystem Economics",
      "Funding, Scale, and Commercial Traction",
      "Business Model Strengths",
      "Structural Risks and Monetization Constraints",
    ],
  },
  {
    id: "swot",
    label: "SWOT Analysis",
    disc: "general",
    categories: ["about", "products", "features", "news", "case_studies"],
    objectives: [
      "Entity Context: Core identity, business model, and market role",
      "Strengths: Core capabilities, market reach, brand equity, and structural internal advantages",
      "Weaknesses: Documented internal limitations, user experience friction, and operational constraints",
      "Opportunities: External growth levers, market expansion, partnerships, and monetization tailwinds",
      "Threats: External competitive pressures, platform/search dependence, regulatory, and market risks",
      "Strategic Implications: Cross-quadrant synthesis and evidence-backed priorities",
      "Strengths: Ecosystem scale, differentiation, and independent user/customer proof",
      "Weaknesses: Commercial model constraints, governance or quality trade-offs, and public gaps",
      "Opportunities: Product/category expansion, underserved segments, and addressing competitor pain points",
      "Threats: Incumbent bundling, emerging alternatives, and structural cost or policy exposure",
      "Strengths: Organizational backing, leadership track record, or technical infrastructure",
      "Weaknesses: Dependency on third-party platforms, traffic channels, or volunteer/external inputs",
      "Opportunities: International reach, new formats, and strategic alliances",
      "Threats: Commoditization, shifting consumer behavior, and reputational or IP/privacy scrutiny",
    ],
    queries: [
      "{e} strengths advantages weaknesses criticisms user experience",
      "{e} growth opportunities expansion competitors threats market risks",
      "{e} business model audience reach revenue strategy",
      "{e} independent analysis pros cons complaints limitations",
      "{e} latest strategic developments partnerships competitive landscape",
    ],
    sections: [
      "Entity and Market Context",
      "Strengths",
      "Weaknesses",
      "Opportunities",
      "Threats",
      "SWOT Summary Matrix",
      "Strategic Implications",
      "Conclusion",
    ],
  },
  {
    id: "positioning",
    label: "Market Positioning",
    disc: "competitor",
    categories: ["positioning", "products", "about", "features", "pricing", "case_studies"],
    objectives: [
      "Category Frame: Market category the entity claims or redefines",
      "Primary ICP: Core buyer persona, role, and company segment targeted",
      "Secondary Personas: Adjacent teams, creators, developers, or enterprise buyers addressed",
      "Headline Promise: Primary above-the-fold messaging and outcome promise",
      "Value Pillars: Core benefit pillars repeated across product and landing pages",
      "Problem Framing: Status-quo pain points or legacy workflows attacked in messaging",
      "Differentiation: Explicit technical, workflow, or speed advantages claimed",
      "Price Positioning: Premium, mid-market, freemium mass-market, or usage-utility framing",
      "Proof Architecture: Metrics, customer logos, case studies, benchmarks, and awards",
      "Competitive Anchors: Named rivals, 'vs' pages, or category archetypes contrasted against",
      "Adoption Motion: Self-serve instant utility vs consultative enterprise transformation",
      "Ecosystem Narrative: Standalone destination vs composable layer integrated into existing stack",
      "Trust & Governance Framing: Enterprise security, privacy, and reliability messaging",
      "Tone & Sophistication: Technical depth vs accessible consumer/creator language",
      "Segment Alignment: Consistency between homepage messaging, pricing tiers, and docs",
      "External Perception: How independent press and reviewers categorize the product",
      "Positioning Gaps: Mismatches between marketing claims and documented user experience",
      "Crowded Claims: Generic category claims shared by competitors",
      "Defensible Wedge: Distinct entry workflow that drives initial land-and-expand",
      "Upmarket Trajectory: Signals of repositioning toward teams/enterprise",
      "White Space: Unclaimed positioning angles supported by product capabilities",
      "Strategic Risks: Positioning squeeze between low-cost tools and enterprise suites",
    ],
    queries: [
      "{e} market positioning target audience value proposition",
      "{e} differentiation vs competitors category leader",
      "{e} case studies enterprise customers adoption",
      "{e} independent analyst review market perception",
      "{e} product strategy messaging evolution announcements",
    ],
    sections: [
      "Category Definition and Market Frame",
      "Target Audience and Ideal Customer Profiles",
      "Core Value Proposition and Messaging Pillars",
      "Problem Narrative and Status-Quo Contrast",
      "Competitive Differentiation and Wedge Strategy",
      "Pricing and Packaging Positioning",
      "Proof Points, Social Proof, and Enterprise Credibility",
      "Alignment Across Website, Product, and Pricing",
      "External Market Perception vs Self-Positioning",
      "Competitive Landscape Positioning Map",
      "Positioning Strengths, Overlaps, and White Space",
      "Strategic Positioning Risks",
    ],
  },
  {
    id: "brand",
    label: "Brand Analysis",
    disc: "company",
    categories: ["about", "products", "pricing", "blog", "news", "case_studies"],
    objectives: [
      "Brand Identity: Core brand identity, parent organization relationship, and naming architecture",
      "Brand History: Brand origin, key rebrands or milestones, and category evolution",
      "Visual Identity: Observable visual system, typography/color cues, layout style, and UI aesthetic",
      "Brand Voice: Verbal tone, register, clarity, and editorial voice across public pages",
      "Messaging Architecture: Primary taglines, headline hierarchy, and narrative themes",
      "Positioning: Category positioning and core promise made to users and buyers",
      "Value Proposition: Functional, workflow, and emotional value propositions",
      "Target Audiences: Consumer, professional, developer, team, and enterprise audience tiers",
      "Brand Personality: Archetype traits (e.g. technical authority, approachable assistant, craft-led)",
      "Product Ecosystem: Sub-brands, model/tier naming conventions, apps, and extensions",
      "Pricing Positioning: How free, pro, team, and enterprise tiers shape brand accessibility vs exclusivity",
      "Brand Differentiation: Distinct brand cues separating the entity from direct rivals",
      "Trust Signals: Safety, privacy, compliance, provenance, and institutional credibility cues",
      "Public Reputation: Media coverage themes, institutional standing, and public controversies",
      "Customer Perception: User sentiment, praised attributes, and recurring brand criticisms",
      "Distribution & Touchpoints: Web, mobile apps, APIs, partnerships, and community channels",
      "Competitor Positioning: Brand contrast against primary category competitors",
      "Brand Consistency: Coherence across homepage, product pages, pricing, help docs, and policy pages",
      "Brand Strengths: Equity drivers, recall, category leadership, and user advocacy",
      "Brand Weaknesses: Naming complexity, trust friction, or messaging dilution",
      "Growth Opportunities: Brand extension, enterprise trust building, or segment clarity",
      "Brand Risks: Reputational, safety, competitive imitation, or commoditization risks",
    ],
    queries: [
      "{e} official brand guidelines logo typography colors",
      "{e} company history founders ownership acquisition milestones",
      "{e} official product positioning messaging value proposition",
      "{e} customer reviews reputation user perception pros cons",
      "{e} independent brand analysis market differentiation competitors",
    ],
    sections: [
      "Brand Overview and Identity Architecture",
      "History and Evolution",
      "Brand Identity",
      "Visual Identity",
      "Voice and Messaging",
      "Market Positioning",
      "Target Audience",
      "Product Ecosystem and Tier Naming Strategy",
      "Customer Perception",
      "Strategic Assessment",
      "Trust Signals, Safety, and Institutional Credibility",
      "Competitive Brand Differentiation",
    ],
  },
  {
    id: "tech_stack",
    label: "Technology Stack Analysis",
    disc: "general",
    categories: ["docs", "security", "features", "products", "changelog"],
    objectives: [
      "Frontend Framework: Detectable web framework, rendering architecture (SSR/CSR/SSG), and build markers",
      "CMS & Content: Content management system, headless CMS, or documentation engine indicators",
      "Styling & UI: Detectable CSS/UI asset patterns, fonts, and client bundle indicators",
      "Analytics & Telemetry: Publicly visible analytics, tag managers, or product telemetry scripts",
      "Customer & Support Tooling: Chat widgets, helpdesk platforms, status pages, and CRM scripts",
      "Payments & Billing: Detectable checkout, billing, or subscription infrastructure (e.g. Stripe)",
      "Authentication & Identity: SSO/OAuth providers, auth endpoints, and enterprise identity protocols",
      "Public APIs & SDKs: Documented REST/GraphQL/WebSocket APIs, webhooks, and official SDK languages",
      "Integrations: Native third-party app connectors, MCP/plugin ecosystems, and data pipelines",
      "Hosting & Edge/CDN: Observable DNS/CDN/edge indicators and asset delivery domains",
      "AI & Data Infrastructure: Publicly disclosed AI models, vector/search infrastructure, or compute partners",
      "Security Posture: Security documentation, SOC 2 / ISO / GDPR disclosures, encryption claims, bug bounty",
      "Status & Reliability: Uptime SLA disclosures, status page architecture, and multi-region notes",
      "Client Platforms: Native iOS, Android, macOS, Windows, CLI, or browser extension technologies",
      "Import/Export Formats: Supported file parsers, export formats, and protocol standards",
      "Rate Limits & Quotas: Documented API rate limits, payload bounds, and concurrency limits",
      "Developer Experience: OpenAPI specs, sandbox environments, changelogs, and versioning practices",
      "Robots & Sitemap Hygiene: Crawlability, robots.txt directives, and structured JSON-LD metadata",
      "Performance Signals: Asset organization, media CDN usage, and client-rendering trade-offs",
      "Technical Strengths: Modernity, extensibility, and enterprise readiness of visible architecture",
      "Technical Limitations: Client-side dependencies, undocumented internals, or integration gaps",
      "Evidence Boundaries: Distinction between markup-detected tools and vendor-disclosed backend stack",
    ],
    queries: [
      "{e} developer documentation API SDK architecture",
      "{e} security compliance SOC2 infrastructure encryption",
      "{e} engineering blog technology stack infrastructure",
      "{e} integrations webhooks status SLA",
      "{e} technical limitations rate limits platform support",
    ],
    sections: [
      "Observable Architecture Summary",
      "Frontend Framework and Rendering Indicators",
      "CMS, Documentation, and Content Delivery",
      "Analytics, Marketing, and Customer Support Tooling",
      "Payments, Authentication, and Identity Systems",
      "Public APIs, SDKs, and Developer Platform",
      "Third-Party Integrations and Ecosystem",
      "Hosting, CDN, and Disclosed Backend Infrastructure",
      "Security, Compliance, and Reliability Disclosures",
      "Client Platforms and Data Portability",
      "Technical Strengths and Documented Limitations",
    ],
    disclaimer: "Only technologies indicated by public evidence are reported; absence of evidence is not evidence of absence.",
  },
  {
    id: "trust",
    label: "Website Trust Analysis",
    disc: "company",
    categories: ["about", "contact", "legal", "security", "pricing", "faq"],
    objectives: [
      "Corporate Transparency: Named legal entity, jurisdiction, registration details, and ownership clarity",
      "Leadership Visibility: Named founders, executives, or accountable operators",
      "Contact Channels: Verifiable email, support portal, physical address, and abuse/security contacts",
      "Terms of Service: Published Terms of Service clarity, governing law, and liability disclosures",
      "Privacy Policy: Personal data collection, retention, third-party sharing, and user deletion rights",
      "AI & Data Usage: Explicit disclosures on whether customer data trains models or is shared",
      "Billing & Cancellation: Pricing clarity, auto-renewal disclosures, cancellation ease, and refund rules",
      "Security Disclosures: Published security practices, encryption, SOC 2 / ISO / HIPAA / GDPR claims",
      "Status & Incident Transparency: Public status page, incident history, and uptime commitments",
      "Domain & Website Hygiene: Canonical URLs, HTTPS delivery, policy accessibility, and broken-link signals",
      "Marketing Claim Specificity: Substantiated metrics and named case studies vs unverifiable claims",
      "Independent Reviews: Presence and rating patterns on established third-party review platforms",
      "Media & Institutional Mentions: Coverage in reputable independent press or industry directories",
      "Documented Complaints: Publicly reported billing, support, reliability, or account-lock issues",
      "Regulatory or Legal Notices: Publicly reported disputes, enforcement actions, or safety advisories",
      "Community Feedback: Recurring praise and warnings in developer or user forums",
      "Account & Access Controls: 2FA/MFA, SSO, data export, and account deletion documentation",
      "Subprocessors & Vendors: Published subprocessor list and infrastructure transparency",
      "Support Responsiveness Signals: Documented support tiers, channels, and SLA availability",
      "Positive Trust Indicators: Consolidated institutional, policy, and reputational strengths",
      "Trust Gaps & Concerns: Missing disclosures, ambiguous terms, or recurring user complaints",
      "Verification Scope: Clear boundaries of what public web evidence can and cannot verify",
    ],
    queries: [
      "{e} legal company registration ownership headquarters contact",
      "{e} customer reviews complaints billing support reputation",
      "{e} privacy policy data security SOC2 compliance",
      "{e} terms refund cancellation policy issues",
      "{e} news regulatory disputes security incidents",
    ],
    sections: [
      "Website Ownership",
      "Publisher Credibility",
      "Content Transparency",
      "Source Quality",
      "Commercial Disclosures",
      "Security Indicators",
      "Reputation",
      "Risks and Limitations",
      "Overall Assessment",
    ],
    disclaimer: "This is not a security or legal audit and does not declare the website safe or unsafe.",
  },
  {
    id: "custom",
    label: "Custom Research",
    disc: "general",
    categories: ["about", "products", "features", "pricing", "docs", "news"],
    objectives: [
      "Primary Question: Direct factual evidence addressing the user's stated research objective",
      "Entity Context: Organization identity, primary domain purpose, and core offerings",
      "Product & Capabilities: Specific features, workflows, and technical details relevant to the query",
      "Commercial & Pricing: Relevant pricing, plans, quotas, or business model details",
      "Target Audience: Intended users, segments, and documented use cases",
      "Official Claims: Statements, metrics, and dates published on official pages",
      "Independent Evidence: Third-party corroboration, reviews, or press coverage",
      "Comparisons & Alternatives: Relevant competitors or benchmarks mentioned in sources",
      "Constraints & Limitations: Documented caveats, exclusions, or technical limits",
      "Disagreements: Conflicting figures, prices, or dates across official and external sources",
      "Recent Developments: Dated product updates, policy changes, or announcements",
      "Ecosystem & Integrations: APIs, partners, or platform dependencies tied to the topic",
      "Trust & Governance: Security, privacy, or legal policies affecting the topic",
      "Evidence Gaps: Specific sub-questions that remain unanswered in public sources",
    ],
    queries: [
      "{e} {q}",
      "{e} overview features pricing documentation",
      "{e} independent review analysis {q}",
      "{e} vs alternatives comparison {q}",
      "{e} latest news updates announcements",
    ],
    sections: [
      "Direct Findings on Research Objective",
      "Entity and Offering Context",
      "Detailed Capability and Workflow Evidence",
      "Commercial, Pricing, and Policy Findings",
      "Independent Perspectives and Corroboration",
      "Comparative Context and Alternatives",
      "Documented Constraints, Risks, and Gaps",
    ],
  },
];

export const MODE_LABELS = MODE_DEFS.map((m) => m.label);
export const modeByLabel = (l: string) => MODE_DEFS.find((m) => m.label === l || m.id === l);
export const modeDef = (id: ModeId) => MODE_DEFS.find((m) => m.id === id)!;
void MODE_IDS;

export type Question = { id: string; label: string; kind: "text" | "choice"; options?: string[]; modes?: ModeId[] };
export const QUESTIONS: Question[] = [
  { id: "objective", label: "What do you most want to learn?", kind: "text" },
  { id: "audience", label: "Who is this report for?", kind: "choice", options: ["Myself", "Team or stakeholders", "Investors", "Customers"] },
  { id: "interests", label: "Areas of special interest (optional)", kind: "text" },
  { id: "competitors", label: "Competitor names or URLs to include", kind: "text", modes: ["competitor", "comparison", "swot", "positioning", "brand"] },
  { id: "detail", label: "Desired report detail", kind: "choice", options: ["Concise", "Standard", "Detailed", "Comprehensive"] },
];
export const questionsFor = (m: ModeId) => QUESTIONS.filter((q) => !q.modes || q.modes.includes(m));

export function extraSites(req: RequestInput): string[] {
  const fromAnswers =
    req.mode === "comparison"
      ? (req.answers?.competitors ?? "").split(/[\s,]+/).filter((t) => /\.[a-z]{2,}/i.test(t))
      : [];
  return [...new Set([...(req.extraUrls ?? []), ...fromAnswers])].filter((u) => u.trim().length > 0).slice(0, 4);
}

export const BUDGETS = {
  quick: { pages: 5, searches: 2, aiAttempts: 2, pdfs: 1 },
  standard: { pages: 12, searches: 5, aiAttempts: 4, pdfs: 2 },
  deep: { pages: 25, searches: 10, aiAttempts: 7, pdfs: 4 },
} as const;

const OBJECTIVE_TARGETS: Record<DepthId, number> = {
  quick: 6,      // 5–7 target band
  standard: 10,  // 9–12 target band
  deep: 18,      // 16–22 target band
};

const SECTION_TARGETS: Record<DepthId, number> = {
  quick: 5,      // 4–6 target band
  standard: 8,   // 7–9 target band
  deep: 12,      // 10–14 target band
};

/** Deterministic template converter: broad research objective -> specific answerable research questions. */
export function questionsForObjective(topic: string, entityName: string, entityType?: EntityType): string[] {
  const low = topic.toLowerCase();
  if (/\b(strategic implications?|cross-quadrant|swot synthesis)\b/.test(low)) {
    return [
      `How do ${entityName}'s documented strengths and weaknesses interact with external opportunities and threats?`,
      `What strategic trade-offs (such as monetization versus user/community retention or competitive defense) are evidenced by retrieved sources?`,
      `Which actionable strategic priorities follow directly from ${entityName}'s evidenced SWOT profile?`,
    ];
  }
  if (/\b(founder|founders|co-founder|founding|history|origin|acquisition|ownership|established|launched)\b/.test(low)) {
    return [
      `Who founded ${entityName}?`,
      `When was ${entityName} founded and when did the product launch?`,
      `What roles did the founders hold at ${entityName}?`,
      `What major ownership changes, acquisitions, or milestones shaped ${entityName}?`,
      `Are there conflicting historical accounts regarding ${entityName}'s founding or history?`,
    ];
  }
  if (/\b(visual identity|brand identity|brand guide|guidelines|logo|typography|color|mascot|design language|naming)\b/.test(low)) {
    return [
      `What visual marks, logos, or symbols does ${entityName} use?`,
      `What does ${entityName}'s official brand guide specify for typography, colors, and logo usage?`,
      `What brand attributes and naming conventions are officially documented?`,
      `How has ${entityName}'s visual and brand identity evolved over time?`,
    ];
  }
  if (/\b(brand voice|tone|messaging|tagline|narrative|personality)\b/.test(low)) {
    return [
      `What verbal tone, editorial voice, and register does ${entityName} use on official pages?`,
      `What primary taglines, headline promises, and narrative themes define ${entityName}'s messaging?`,
      `How consistent is ${entityName}'s messaging across homepage, product, and documentation pages?`,
    ];
  }
  if (/\b(customer perception|reputation|review|sentiment|feedback|complaint|praise)\b/.test(low)) {
    return [
      `What do independent customer reviews report about ${entityName}?`,
      `What recurring positive experiences are documented by users?`,
      `What recurring complaints or criticisms are documented?`,
      `What sample-size or selection limitations affect review representativeness?`,
    ];
  }
  if (/\b(pricing|plans|tiers|monetization|revenue|billing|quota|free tier|business model)\b/.test(low)) {
    if (entityType === "ad_funded_platform" || entityType === "community_platform") {
      return [
        `How does ${entityName} generate revenue through advertising, sponsorships, or partnerships while keeping core content free?`,
        `What audience scale, traffic, or advertiser capabilities underpin ${entityName}'s commercial model?`,
        `What trade-offs between ad load/monetization and reader or community experience are documented?`,
      ];
    }
    if (entityType === "media_publisher" || entityType === "publication") {
      return [
        `How does ${entityName} combine advertising, subscriptions, licensing, or syndication to fund publishing?`,
        `What audience access rules (paywalls, registration, or free access) and commercial disclosures are published?`,
      ];
    }
    if (entityType === "government_organization" || entityType === "nonprofit" || entityType === "educational_institution") {
      return [
        `How is ${entityName} funded (public appropriations, grants, donations, or institutional fees)?`,
        `What public access policies or institutional resource constraints are documented?`,
      ];
    }
    return [
      `What free and paid plans does ${entityName} publish, with exact pricing and billing cadence?`,
      `What feature limits, quotas, or enterprise terms differentiate ${entityName}'s tiers?`,
      `How does ${entityName} monetize individual, team, and enterprise segments?`,
    ];
  }
  if (/\b(competitor|alternative|differentiation|positioning|comparison|moat)\b/.test(low)) {
    return [
      `Who are ${entityName}'s primary direct competitors and adjacent alternatives?`,
      `How does ${entityName} differentiate on capabilities, ecosystem, and positioning?`,
      `Where do independent sources identify competitive advantages or vulnerabilities?`,
    ];
  }
  if (/\b(trust|security|privacy|compliance|governance|controversy|risk)\b/.test(low)) {
    return [
      `What security certifications, privacy controls, and governance disclosures does ${entityName} publish?`,
      `What public controversies, incidents, or trust concerns are documented by independent sources?`,
    ];
  }
  if (/\bstrengths?\b/.test(low)) {
    return [
      `What internal capabilities, scale metrics, or brand advantages differentiate ${entityName}?`,
      `What documented evidence from official and independent sources supports these internal strengths?`,
    ];
  }
  if (/\bweaknesses?\b/.test(low)) {
    return [
      `What internal operational, product, user-experience, or governance constraints affect ${entityName}?`,
      `What recurring user or independent criticisms document these weaknesses?`,
    ];
  }
  if (/\bopportunit(?:y|ies)\b/.test(low)) {
    return [
      `What external market, partnership, format, or audience developments create growth opportunities for ${entityName}?`,
      `What documented trends or recent initiatives indicate credible expansion paths?`,
    ];
  }
  if (/\bthreats?\b/.test(low)) {
    return [
      `What external competitive, platform/search, regulatory, or market risks threaten ${entityName}?`,
      `Which named competitors or structural shifts are cited by independent sources?`,
    ];
  }
  const cleanTopic = topic.replace(/^[^:]{2,32}:\s*/, "").trim();
  return [
    `What verified facts from official and independent sources address "${cleanTopic}" for ${entityName}?`,
    `What specific dates, figures, or named attributes support findings on "${cleanTopic}"?`,
  ];
}

/** Deterministically maps a research objective to existing or newly suggested report sections. */
export function mapObjectiveToSections(topic: string, availableSections: string[]): string[] {
  const low = topic.toLowerCase();
  if (/^strengths?:/i.test(topic) || /\b(core strengths?|internal advantages?)\b/.test(low)) {
    const matched = availableSections.filter((s) => /\bstrengths?\b/i.test(s));
    if (matched.length) return matched.slice(0, 2);
  }
  if (/^weaknesses?:/i.test(topic) || /\b(internal weaknesses?|user experience friction)\b/.test(low)) {
    const matched = availableSections.filter((s) => /\bweaknesses?|limitations?\b/i.test(s));
    if (matched.length) return matched.slice(0, 2);
  }
  if (/^opportunit(?:y|ies):/i.test(topic) || /\b(external growth|opportunities)\b/.test(low)) {
    const matched = availableSections.filter((s) => /\bopportunit/i.test(s));
    if (matched.length) return matched.slice(0, 2);
  }
  if (/^threats?:/i.test(topic) || /\b(external competitive|threats)\b/.test(low)) {
    const matched = availableSections.filter((s) => /\bthreats?|risks?\b/i.test(s));
    if (matched.length) return matched.slice(0, 2);
  }
  if (/\b(strategic implications?|swot synthesis|cross-quadrant)\b/.test(low)) {
    const matched = availableSections.filter((s) => /\b(swot|strategic|conclusion)\b/i.test(s));
    if (matched.length) return matched.slice(0, 2);
  }
  if (/\b(founder|founders|co-founder|founding|leadership)\b/.test(low)) {
    const matched = availableSections.filter((s) => /\b(founder|history|leadership|overview)\b/i.test(s));
    return matched.length ? matched.slice(0, 2) : ["Founders and History"];
  }
  if (/\b(visual identity|brand guide|logo|typography|color|design)\b/.test(low)) {
    const matched = availableSections.filter((s) => /\b(visual|design|identity|brand overview)\b/i.test(s));
    return matched.length ? matched.slice(0, 2) : ["Visual Identity"];
  }
  if (/\b(brand voice|tone|messaging|tagline|personality)\b/.test(low)) {
    const matched = availableSections.filter((s) => /\b(voice|tone|messaging|personality)\b/i.test(s));
    return matched.length ? matched.slice(0, 2) : ["Voice and Messaging"];
  }
  if (/\b(customer perception|reputation|review|sentiment)\b/.test(low)) {
    const matched = availableSections.filter((s) => /\b(reputation|perception|review|sentiment|trust)\b/i.test(s));
    return matched.length ? matched.slice(0, 2) : ["Customer Perception"];
  }
  if (/\b(product ecosystem|sub-brands?|tier naming|naming conventions|apps, and extensions)\b/.test(low)) {
    const matched = availableSections.filter((s) => /\b(ecosystem|tier naming|sub-brand|product)\b/i.test(s));
    return matched.length ? matched.slice(0, 2) : ["Product Ecosystem and Tier Naming Strategy"];
  }
  if (/\b(pricing|tier|billing|monetization|business model|advertising revenue)\b/.test(low)) {
    const matched = availableSections.filter((s) => /\b(pricing|business model|monetization|billing|tier|commercial)\b/i.test(s));
    return matched.length ? matched.slice(0, 2) : ["Business Model"];
  }
  if (/\b(competitor|alternative|comparison|differentiation)\b/.test(low)) {
    const matched = availableSections.filter((s) => /\b(competit|compar|different|positioning|alternatives?)\b/i.test(s));
    return matched.length ? matched.slice(0, 2) : ["Competitors"];
  }
  if (/\b(ownership|corporate transparency|legal entity)\b/.test(low)) {
    const matched = availableSections.filter((s) => /\b(ownership|credibility|transparency)\b/i.test(s));
    if (matched.length) return matched.slice(0, 2);
  }
  if (/\b(editorial|source quality|content transparency|publisher credibility)\b/.test(low)) {
    const matched = availableSections.filter((s) => /\b(credibility|transparency|source quality)\b/i.test(s));
    if (matched.length) return matched.slice(0, 2);
  }
  const words = low.split(/[^a-z0-9]+/).filter((w) => w.length >= 4);
  const scored = availableSections
    .map((sec) => ({ sec, hits: words.filter((w) => sec.toLowerCase().includes(w)).length }))
    .filter((x) => x.hits > 0)
    .sort((a, b) => b.hits - a.hits);
  if (scored.length) return scored.slice(0, 2).map((x) => x.sec);
  const titleStem = topic.replace(/^[^:]{2,30}:\s*/, "").replace(/[.?!]+$/, "").trim();
  if (titleStem.length >= 3 && titleStem.length <= 64) {
    return [titleStem[0].toUpperCase() + titleStem.slice(1)];
  }
  return availableSections.slice(0, 1);
}

/** Deterministically builds an entity-anchored, objective-specific search query and intended source category. */
export function buildObjectiveQuery(
  obj: Pick<ResearchObjective, "id" | "text" | "questions">,
  entity: TargetEntity,
): PlannedQuery {
  const low = obj.text.toLowerCase();
  const anchor = entity.queryAnchor;
  const q1 = obj.questions[0] ?? `Investigate ${obj.text} for ${entity.name}`;

  if (/\b(founder|founders|co-founder|founding|history|origin|acquisition|ownership)\b/.test(low)) {
    return {
      query: `${anchor} company founders founding date history acquisition`,
      objectiveIds: [obj.id],
      targetEntity: entity.name,
      researchQuestion: q1,
      intendedSourceCategory: "THIRD_PARTY_REPORTING",
    };
  }
  if (/\b(visual identity|brand guide|guidelines|logo|typography|color|mascot)\b/.test(low)) {
    return {
      query: `${anchor} official brand guidelines logo typography colors`,
      objectiveIds: [obj.id],
      targetEntity: entity.name,
      researchQuestion: q1,
      intendedSourceCategory: "OFFICIAL_DOCUMENTATION",
    };
  }
  if (/\b(brand identity|naming|brand overview|architecture)\b/.test(low)) {
    return {
      query: `${anchor} official brand identity guidelines company positioning`,
      objectiveIds: [obj.id],
      targetEntity: entity.name,
      researchQuestion: q1,
      intendedSourceCategory: "TARGET_OFFICIAL",
    };
  }
  if (/\b(customer perception|reputation|review|sentiment|feedback|complaint)\b/.test(low)) {
    return {
      query: `${anchor} independent customer reviews reputation pros cons`,
      objectiveIds: [obj.id],
      targetEntity: entity.name,
      researchQuestion: q1,
      intendedSourceCategory: "CUSTOMER_REVIEW",
    };
  }
  if (/\b(pricing|plans|tiers|billing|monetization|business model)\b/.test(low)) {
    if (entity.entityType === "ad_funded_platform" || entity.entityType === "community_platform") {
      return {
        query: `${anchor} advertising business model monetization revenue`,
        objectiveIds: [obj.id],
        targetEntity: entity.name,
        researchQuestion: q1,
        intendedSourceCategory: "THIRD_PARTY_ANALYSIS",
      };
    }
    return {
      query: `${anchor} official pricing plans tiers business model`,
      objectiveIds: [obj.id],
      targetEntity: entity.name,
      researchQuestion: q1,
      intendedSourceCategory: "TARGET_OFFICIAL",
    };
  }
  if (/\b(competitor|alternative|comparison|differentiation)\b/.test(low)) {
    return {
      query: `${anchor} competitors brand differentiation market analysis`,
      objectiveIds: [obj.id],
      targetEntity: entity.name,
      researchQuestion: q1,
      intendedSourceCategory: "THIRD_PARTY_ANALYSIS",
    };
  }
  if (/\b(trust|security|privacy|compliance|controversy)\b/.test(low)) {
    return {
      query: `${anchor} security trust compliance controversies news`,
      objectiveIds: [obj.id],
      targetEntity: entity.name,
      researchQuestion: q1,
      intendedSourceCategory: "THIRD_PARTY_REPORTING",
    };
  }
  if (/\bstrengths?\b/.test(low)) {
    return {
      query: `${anchor} strengths advantages market reach capabilities`,
      objectiveIds: [obj.id],
      targetEntity: entity.name,
      researchQuestion: q1,
      intendedSourceCategory: "THIRD_PARTY_ANALYSIS",
    };
  }
  if (/\bweaknesses?\b/.test(low)) {
    return {
      query: `${anchor} weaknesses criticisms user experience limitations`,
      objectiveIds: [obj.id],
      targetEntity: entity.name,
      researchQuestion: q1,
      intendedSourceCategory: "THIRD_PARTY_REPORTING",
    };
  }
  if (/\bopportunit(?:y|ies)\b/.test(low)) {
    return {
      query: `${anchor} growth opportunities expansion partnerships monetization`,
      objectiveIds: [obj.id],
      targetEntity: entity.name,
      researchQuestion: q1,
      intendedSourceCategory: "THIRD_PARTY_ANALYSIS",
    };
  }
  if (/\bthreats?\b/.test(low)) {
    return {
      query: `${anchor} competitors market threats risks challenges`,
      objectiveIds: [obj.id],
      targetEntity: entity.name,
      researchQuestion: q1,
      intendedSourceCategory: "THIRD_PARTY_REPORTING",
    };
  }
  const queryStop = new Set(["and", "for", "the", "with", "from", "made", "that", "this", "into", "over", "how", "what", "when", "where", "across", "their", "other"]);
  const cleanKeywords = obj.text
    .replace(/^[^:]{2,32}:\s*/, "")
    .replace(/[^\w\s-]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !queryStop.has(w.toLowerCase()))
    .slice(0, 6)
    .join(" ");
  // Do not force the word "company" onto non-company entities or standalone custom topics
  const prefix = entity.entityType === "ad_funded_platform" || entity.entityType === "community_platform" || entity.entityType === "individual"
    ? anchor
    : `${anchor}`;
  return {
    query: `${prefix} ${cleanKeywords || "overview"}`.trim(),
    objectiveIds: [obj.id],
    targetEntity: entity.name,
    researchQuestion: q1,
    intendedSourceCategory: "THIRD_PARTY_ANALYSIS",
  };
}

const RESEARCH_DIMENSION_RE =
  /\b(founder|founders|history|origin|ownership|leadership|ceo|revenue|profit|pricing|plans?|tiers?|monetiz|advertising|ads?|users?|daily|monthly|traffic|audience|reach|competitor|alternative|strength|weakness|opportunit|threat|swot|brand|logo|visual|voice|messaging|positioning|product|feature|capability|workflow|review|reputation|trust|security|privacy|moderation|community|editorial|policy|governance|funding|valuation|acquisition|partnership|roadmap|growth|market|strategy|risk|limitation|controvers|tech|stack|api|seo|ai|search|wiki|creator|subscriber|engagement|churn|retention|comparison|compare|analysis|overview|summary)\b/i;

/**
 * Detects materially ambiguous or seemingly unrelated custom user objectives (e.g., "Michael Jordan"
 * entered for Fandom) BEFORE spending API credits, returning structured clarification options so AWRA
 * never silently assumes a corporate relationship or fabricates links.
 */
export function detectAmbiguousObjectives(
  objectives: ResearchObjective[],
  primaryEntity: TargetEntity,
): ObjectiveClarification[] {
  const entityTerms = new Set(
    [
      primaryEntity.name.toLowerCase(),
      primaryEntity.domain.toLowerCase(),
      primaryEntity.domain.split(".")[0]?.toLowerCase() ?? "",
      ...(primaryEntity.parent ? [primaryEntity.parent.toLowerCase()] : []),
      ...primaryEntity.terms.map((t) => t.toLowerCase()),
    ].filter((t) => t.length >= 2),
  );
  const clarifications: ObjectiveClarification[] = [];

  for (const obj of objectives) {
    if (obj.removed || obj.source !== "user_added") continue;
    const raw = obj.text
      .replace(/^(?:Primary Focus|Special Interest|User Objective|Additional Objective|Named Competitors):\s*/i, "")
      .trim();
    if (!raw || raw.length < 3 || raw.length > 65) continue;
    // Skip already clarified objectives (containing explicit relationship phrasing)
    if (/\b(presence on|coverage on|wiki page|separately|independent topic|relationship with|confirmed)\b/i.test(raw)) continue;
    // Skip normal research dimension questions (e.g. "Users daily", "Founders and history", "Ad revenue")
    if (RESEARCH_DIMENSION_RE.test(raw)) continue;

    const words = raw.split(/\s+/).filter(Boolean);
    if (words.length > 4) continue;
    const rawLow = raw.toLowerCase();
    const mentionsEntity = [...entityTerms].some((t) => rawLow.includes(t));
    if (mentionsEntity) continue;

    // Short standalone topic / proper noun with no stated relationship to the target entity -> ask clarification!
    const isWikiOrCommunity =
      primaryEntity.entityType === "ad_funded_platform" || primaryEntity.entityType === "community_platform";
    const suggestedInterpretations = isWikiOrCommunity
      ? [
          `Investigate ${raw}'s presence and community coverage on ${primaryEntity.name}`,
          `Analyse a specific ${raw} wiki page on ${primaryEntity.name}`,
          `Research ${raw} separately as an independent topic`,
          `Investigate any documented relationship between ${raw} and ${primaryEntity.name}`,
        ]
      : [
          `Investigate how ${primaryEntity.name} relates to or covers ${raw}`,
          `Research ${raw} separately as an independent topic`,
          `Compare ${primaryEntity.name} with ${raw}`,
        ];
    clarifications.push({
      objectiveId: obj.id,
      objectiveText: raw,
      reason: `"${raw}" does not specify its relationship to ${primaryEntity.name}. Clarify intent before running so AWRA does not assume an unintended corporate connection.`,
      suggestedInterpretations,
      confirmed: false,
    });
  }
  return clarifications;
}

/** Entity-type-aware adaptation of mode objectives so non-SaaS entities never get irrelevant SaaS pricing prompts. */
function entityAdaptedModeObjectives(mode: ModeId, entityType: EntityType, def: ModeDef): string[] {
  if (mode === "swot") {
    if (entityType === "ad_funded_platform" || entityType === "community_platform") {
      return [
        "Entity Context: Platform identity, scale, advertising-funded media/community model, and market role",
        "Strengths: Audience reach, organic search visibility, community-contributed content library, and brand recognition",
        "Weaknesses: Heavy advertising load, reader UX complaints, content moderation challenges, and volunteer editor friction",
        "Opportunities: Advertiser targeting, owned editorial/entertainment partnerships, international audience growth, and UX improvements",
        "Threats: Independent wiki forks, search/AI-overview traffic erosion, ad-blocker adoption, and rival community platforms",
        "Strategic Implications: Cross-quadrant synthesis balancing monetization against community retention",
        "Strengths: Network effects across entertainment/gaming communities and advertiser scale",
        "Weaknesses: Dependence on volunteer contributors and variable article quality across wikis",
        "Opportunities: First-party audience data, video/sponsorship formats, and creator/community tooling",
        "Threats: Algorithm shifts on major search engines and rising privacy restrictions on ad targeting",
      ];
    }
    if (entityType === "media_publisher" || entityType === "publication") {
      return [
        "Entity Context: Editorial mandate, ownership, publishing model, and audience positioning",
        "Strengths: Editorial authority, archival depth, institutional reputation, and source credibility",
        "Weaknesses: Monetization pressure, paywall/ad UX trade-offs, and legacy publishing constraints",
        "Opportunities: Licensing for education/enterprise, multimedia formats, and direct subscriber relationships",
        "Threats: AI answer engines reducing referral traffic, free reference alternatives, and advertising volatility",
        "Strategic Implications: Balancing editorial independence with sustainable digital distribution",
        "Strengths: Fact-checking standards, named contributors, and long-standing brand trust",
        "Weaknesses: Content update cadence or narrow reach compared to real-time social platforms",
      ];
    }
    if (entityType === "ecommerce_business") {
      return [
        "Entity Context: Storefront identity, product categories, and retail positioning",
        "Strengths: Product assortment, brand trust, pricing competitiveness, and fulfillment capabilities",
        "Weaknesses: Shipping/return friction, customer support complaints, or narrow catalog depth",
        "Opportunities: Category expansion, loyalty/repeat purchase loops, and omnichannel reach",
        "Threats: Marketplace giants, price competition, customer acquisition costs, and supply-chain pressure",
        "Strategic Implications: Strengthening differentiation and conversion economics",
      ];
    }
    if (entityType === "government_organization" || entityType === "educational_institution" || entityType === "nonprofit") {
      return [
        "Entity Context: Public mission, institutional mandate, governance, and constituency served",
        "Strengths: Institutional authority, public trust, open programs/resources, and stakeholder reach",
        "Weaknesses: Funding constraints, accessibility or usability barriers, and slow operational updates",
        "Opportunities: Digital service modernization, institutional partnerships, and broader public access",
        "Threats: Budget/funding volatility, misinformation, technological disruption, and shifting policy priorities",
        "Strategic Implications: Sustaining public impact and operational resilience",
      ];
    }
  }

  if (mode === "business_model" || mode === "company_profile" || mode === "website_summary") {
    if (entityType === "ad_funded_platform" || entityType === "community_platform") {
      return def.objectives.map((o) =>
        /pricing structure|subscription plans|free plan|seat|credit|quota/i.test(o)
          ? "Monetization & Community Model: Advertising revenue, sponsorships, audience reach, and volunteer/community contributions"
          : o,
      );
    }
    if (entityType === "media_publisher" || entityType === "publication") {
      return def.objectives.map((o) =>
        /pricing structure|subscription plans|free plan|saas|workflow|credit|quota/i.test(o)
          ? "Editorial & Publishing Model: Editorial standards, content verification, subscriptions/advertising mix, and readership"
          : o,
      );
    }
    if (entityType === "government_organization" || entityType === "educational_institution" || entityType === "nonprofit") {
      return def.objectives.filter((o) => !/pricing|subscription|monetization|enterprise terms|unit economics/i.test(o));
    }
  }

  if (mode === "trust" && (entityType === "media_publisher" || entityType === "publication" || entityType === "ad_funded_platform")) {
    return [
      "Website Ownership: Legal owner, parent organization, corporate structure, and accountable editors/operators",
      "Publisher Credibility: Editorial standards, fact-checking policies, institutional standing, and historical track record",
      "Content Transparency: Author attribution, revision/update dates, editorial vs user-generated labeling, and corrections policy",
      "Source Quality: Citation practices, primary-source verification, and reliability across subject areas",
      "Commercial Disclosures: Advertising, sponsorships, affiliate links, and paid-subscription transparency",
      "Security Indicators: HTTPS delivery, published privacy/data policies, and verifiable trust disclosures",
      "Reputation: Independent third-party assessments, press coverage, and public criticisms",
      "Risks and Limitations: Documented content-quality risks, bias/moderation gaps, and verification boundaries",
    ];
  }

  return def.objectives;
}

/** Entity-adapted search queries ensuring full mode coverage even on Quick depth (2 searches). */
function entityAdaptedQueries(
  mode: ModeId,
  entityType: EntityType,
  def: ModeDef,
  anchor: string,
  otherAnchor: string,
  domainOrName: string,
  shortInstruction: string,
): string[] {
  if (mode === "swot") {
    if (entityType === "ad_funded_platform" || entityType === "community_platform") {
      return [
        `${anchor} platform strengths audience reach weaknesses ad load community criticisms`,
        `${anchor} growth opportunities advertising strategy competitors wiki alternatives threats`,
        `${anchor} business model revenue moderation reader experience`,
        `${anchor} independent analysis wiki forks search traffic AI threats`,
        `${anchor} company ownership acquisitions recent strategic developments`,
      ];
    }
    if (entityType === "media_publisher" || entityType === "publication") {
      return [
        `${anchor} editorial strengths credibility weaknesses criticisms monetization`,
        `${anchor} growth opportunities digital strategy competitors AI search threats`,
        `${anchor} ownership business model readership analysis`,
        `${anchor} independent reviews reputation challenges`,
        `${anchor} recent developments partnerships strategy`,
      ];
    }
    if (entityType === "ecommerce_business") {
      return [
        `${anchor} strengths product catalog weaknesses customer complaints shipping`,
        `${anchor} growth opportunities expansion competitors marketplace threats`,
        `${anchor} business model pricing customer reviews`,
        `${anchor} market risks supply chain competitive pressure`,
      ];
    }
    if (entityType === "government_organization" || entityType === "educational_institution" || entityType === "nonprofit") {
      return [
        `${anchor} mission programs strengths challenges limitations`,
        `${anchor} strategic opportunities partnerships funding risks threats`,
        `${anchor} governance transparency impact public reception`,
      ];
    }
  }

  if (mode === "trust" && (entityType === "media_publisher" || entityType === "publication" || entityType === "ad_funded_platform")) {
    return [
      `${anchor} ownership publisher credibility editorial standards fact checking`,
      `${anchor} reliability accuracy independent reviews criticisms reputation`,
      `${anchor} privacy policy commercial disclosures advertising transparency`,
      `${anchor} controversies source quality limitations analysis`,
      `${anchor} security disclosures governance leadership`,
    ];
  }

  if ((mode === "company_profile" || mode === "website_summary" || mode === "business_model") && (entityType === "ad_funded_platform" || entityType === "community_platform")) {
    return [
      `${anchor} overview ownership history audience reach platform`,
      `${anchor} advertising business model monetization community moderation`,
      `${anchor} user experience criticisms competitors alternatives`,
      `${anchor} recent news acquisitions strategic developments`,
      `${anchor} independent analysis reputation limitations`,
    ];
  }

  return def.queries
    .map((q) =>
      q
        .replace(/\{e\}/g, anchor)
        .replace(/\{s\}/g, anchor)
        .replace(/\{d\}/g, domainOrName)
        .replace(/\{o\}/g, otherAnchor)
        .replace(/\{q\}/g, shortInstruction || "overview capabilities")
        .replace(/\s+/g, " ")
        .trim(),
    )
    .filter((q) => !q.includes("{o}") && (!otherAnchor ? !/\s+vs\s+$/i.test(q) : true));
}

/** Derives question-driven custom report sections from the user's actual prompt instead of forcing a generic template. */
function deriveCustomResearchSections(instruction: string, entity: TargetEntity, depth: DepthId): string[] {
  const clean = instruction.trim();
  if (!clean) {
    return depth === "quick"
      ? ["Entity and Offering Context", "Key Public Findings", "Independent Perspectives", "Limitations and Conclusion"]
      : ["Entity and Offering Context", "Core Offerings and Capabilities", "Independent Perspectives", "Comparative Context", "Limitations and Conclusion"];
  }
  // Split multi-part custom questions cleanly on newlines, semicolons, or question marks
  const clauses = clean
    .split(/[;\n?]+|\band\b(?=\s+(?:how|what|who|why|when|compare|analyze|analyse|identify|evaluate))/i)
    .map((c) => c.trim().replace(/^[•\-*\d.)\s]+/, "").replace(/[.?!]+$/, "").trim())
    .filter((c) => c.length >= 4 && c.length <= 90);

  const customHeadings: string[] = [];
  for (const clause of clauses.slice(0, depth === "quick" ? 2 : depth === "standard" ? 4 : 5)) {
    const titled = clause[0].toUpperCase() + clause.slice(1);
    if (!customHeadings.some((h) => h.toLowerCase() === titled.toLowerCase())) {
      customHeadings.push(titled);
    }
  }
  const base = [
    `${entity.name} Context and Overview`,
    ...(customHeadings.length ? customHeadings : ["Direct Findings on Research Objective"]),
    ...(depth !== "quick" ? ["Supporting Metrics and Documented Evidence"] : []),
    "Independent Evidence and Perspectives",
    ...(depth !== "quick" ? ["Comparative Context and Implications"] : []),
    ...(depth === "deep" ? ["Operational Constraints, Risks, and Trade-Offs"] : []),
    "Conclusion and Evidence Limitations",
  ];
  return base;
}

/**
 * Selects mode-specific sections cleanly by depth WITHOUT ever silently slicing off mandatory categories
 * (e.g. SWOT ALWAYS retains all 4 quadrants + Matrix + Strategic Implications + Conclusion on Quick/Standard/Deep).
 */
function selectModeSections(mode: ModeId, entity: TargetEntity, def: ModeDef, depth: DepthId, instruction: string): string[] {
  const entityType = entity.entityType ?? "company";

  if (mode === "swot") {
    // All 4 SWOT categories + Matrix + Strategic Implications + Conclusion are mandatory at every depth!
    return [...def.sections];
  }
  if (mode === "custom") {
    return deriveCustomResearchSections(instruction, entity, depth);
  }
  if (mode === "brand") {
    if (depth === "quick") {
      return [
        "Brand Overview and Identity Architecture",
        "History and Evolution",
        "Visual Identity",
        "Voice and Messaging",
        "Market Positioning",
        "Customer Perception",
        "Strategic Assessment",
      ];
    }
    return depth === "standard" ? def.sections.slice(0, 10) : [...def.sections];
  }
  if (mode === "company_profile") {
    if (entityType === "individual") {
      return ["Public Profile Overview", "Background and Experience", "Public Work and Projects", "Independent References", "Conclusion"];
    }
    if (depth === "quick") {
      return [
        "Company Overview",
        "Founders and History",
        "Products and Services",
        "Business Model",
        "Competitors",
        "Conclusion",
      ];
    }
    return depth === "standard" ? def.sections.slice(0, 9) : [...def.sections];
  }
  if (mode === "product_pricing") {
    const base =
      entityType === "ad_funded_platform" || entityType === "nonprofit" || entityType === "government_organization"
        ? def.sections.map((s) => (s === "Pricing and Commercial Model" ? "Access and Monetization Model" : s))
        : def.sections;
    if (depth === "quick") {
      return [
        base[0], // Product Overview
        base[2], // Features and Capabilities
        base[3], // Pricing / Commercial Model
        base[5], // Strengths
        base[6], // Limitations
        base[7], // Alternatives
        base[8], // Overall Assessment
      ];
    }
    return depth === "standard" ? base.slice(0, 9) : [...base];
  }
  if (mode === "competitor") {
    const omitPricing = ["ad_funded_platform", "community_platform", "government_organization", "nonprofit"].includes(entityType);
    const filtered = omitPricing ? def.sections.filter((s) => s !== "Pricing Comparisons") : def.sections;
    if (depth === "quick") {
      return filtered.slice(0, Math.min(7, filtered.length));
    }
    return depth === "standard" ? filtered.slice(0, 8) : [...filtered];
  }
  if (mode === "trust") {
    if (depth === "quick") {
      return [
        "Website Ownership",
        "Publisher Credibility",
        "Content Transparency",
        "Reputation",
        "Risks and Limitations",
        "Overall Assessment",
      ];
    }
    return [...def.sections];
  }

  // Remaining modes (website_summary, comparison, business_model, positioning, tech_stack, personal_profile)
  let picked = def.sections.slice(0, SECTION_TARGETS[depth]);
  if (
    mode === "website_summary" &&
    ["ad_funded_platform", "community_platform", "government_organization", "educational_institution", "nonprofit"].includes(entityType)
  ) {
    picked = picked.map((s) => (s === "Pricing and Access Model" ? "Monetization and Access Model" : s));
  }
  return picked;
}

function classifyQuerySourceCategory(query: string): SourceOwnershipCategory {
  const low = query.toLowerCase();
  if (/\b(review|reviews|trustpilot|g2|capterra|customer perception|sentiment)\b/.test(low)) return "CUSTOMER_REVIEW";
  if (/\b(guidelines|documentation|docs|api|sdk|brand guide|logo)\b/.test(low)) return "OFFICIAL_DOCUMENTATION";
  if (/\b(official|pricing|plans|product positioning|overview)\b/.test(low)) return "TARGET_OFFICIAL";
  if (/\b(founder|founders|history|acquisition|news|funding|announcements|controversies)\b/.test(low)) return "THIRD_PARTY_REPORTING";
  return "THIRD_PARTY_ANALYSIS";
}

function normalizeTopicKey(text: string): string {
  return text.toLowerCase().replace(/^[^:]{2,32}:\s*/, "").replace(/[^a-z0-9]+/g, " ").trim();
}

function makeStableObjectiveId(prefix: "obj_mode" | "obj_user", index: number, text: string): string {
  const stem = normalizeTopicKey(text).split(" ").slice(0, 3).join("_").slice(0, 24) || `item_${index}`;
  return `${prefix}_${index}_${stem}`;
}

export type ReportLengthSpec = {
  id: ReportLengthId;
  label: string;
  minWords: number;
  maxWords: number;
  maxOutputTokens: number;
  batchRecommended: boolean;
};

/** Resolves report length target words and output token ceiling independently of research depth. */
export function resolveReportLengthSpec(length?: ReportLengthId, customLength?: string): ReportLengthSpec {
  const id: ReportLengthId = length ?? "standard";
  switch (id) {
    case "concise":
      return { id, label: "Concise (500–900 words)", minWords: 500, maxWords: 900, maxOutputTokens: 3_400, batchRecommended: false };
    case "standard":
      return { id, label: "Standard (1,000–1,800 words)", minWords: 1_000, maxWords: 1_800, maxOutputTokens: 6_000, batchRecommended: false };
    case "detailed":
      return { id, label: "Detailed (2,000–3,000 words)", minWords: 2_000, maxWords: 3_000, maxOutputTokens: 9_500, batchRecommended: false };
    case "comprehensive":
      return { id, label: "Comprehensive (3,500–5,000 words)", minWords: 3_500, maxWords: 5_000, maxOutputTokens: 14_500, batchRecommended: true };
    case "custom": {
      const raw = (customLength ?? "").trim();
      const numMatch = /(\d[\d,]*)/.exec(raw);
      const parsed = numMatch ? Number(numMatch[1].replace(/,/g, "")) : 1500;
      const isPages = /\bpages?\b/i.test(raw);
      const target = Math.max(300, Math.min(5_500, isPages ? parsed * 450 : parsed || 1500));
      const minWords = Math.max(250, Math.round(target * 0.85));
      const maxWords = Math.min(5_800, Math.round(target * 1.15));
      const maxOutputTokens = Math.min(15_000, Math.max(3_000, Math.ceil(maxWords * 3.1)));
      return {
        id: "custom",
        label: `Custom (${raw || `${target} words`}; ~${minWords}–${maxWords} words)`,
        minWords,
        maxWords,
        maxOutputTokens,
        batchRecommended: maxWords >= 3_200,
      };
    }
  }
}

/** Deterministic plan builder. Zero AI calls are spent generating objectives, queries, or sections. */
export function buildPlan(
  req: RequestInput,
  entityHint?: { org?: string; title?: string; h1?: string; profileName?: string; description?: string; snippet?: string },
  extraEntityHints?: Record<string, { org?: string; title?: string; h1?: string; profileName?: string; description?: string; snippet?: string }>,
): Plan {
  const def = modeDef(req.mode);
  const a = req.answers ?? {};
  const depth: DepthId = req.depth ?? "standard";
  const sites = [req.url, ...extraSites(req)];
  const relationship: UrlRelationshipId =
    req.urlRelationship ?? (req.mode === "comparison" && sites.length > 1 ? "compare" : "combined");
  const userSubject = (req.plan?.targetSubject ?? req.targetSubject ?? "").trim();

  const targetEntities = sites.map((siteUrl, idx) => {
    const hint = idx === 0 ? entityHint : extraEntityHints?.[siteUrl];
    return resolveEntityInfo(siteUrl, hint?.org, hint?.title, {
      h1: hint?.h1,
      profileName: hint?.profileName,
      description: hint?.description,
      snippet: hint?.snippet,
      userSubject: idx === 0 && userSubject ? userSubject : undefined,
    });
  });

  const primaryEntity = targetEntities[0];
  const secondEntity = targetEntities[1] ?? null;
  const primaryEntityType: EntityType = primaryEntity.entityType ?? "company";
  const suggestedMode = detectProfileSuggestion(sites, req.mode);

  const instruction = (req.question || a.objective || "").trim();
  const modeObjectivesPool = entityAdaptedModeObjectives(req.mode, primaryEntityType, def);
  const baseObjectives = modeObjectivesPool.slice(0, OBJECTIVE_TARGETS[depth]);
  const topics: string[] = [];
  if (instruction) topics.push(`Primary Focus: ${instruction}`);
  topics.push(...baseObjectives);
  if (a.interests?.trim()) topics.push(`Special Interest: ${a.interests.trim()}`);
  if (a.competitors?.trim() && !topics.some((t) => t.includes(a.competitors!.trim()))) {
    topics.push(`Named Competitors: Benchmark against ${a.competitors.trim()}`);
  }
  if (sites.length > 1) {
    if (relationship === "compare") {
      topics.push(
        `Independent Comparison: Evaluate ${targetEntities.map((t) => t.name).join(" vs ")} across consistent criteria and disclose missing facts`,
      );
    } else if (relationship === "primary_references") {
      topics.push(
        `Supporting References: Cross-check primary subject ${primaryEntity.name} against supporting reference URL(s)`,
      );
    } else {
      topics.push(
        `Multi-URL Evidence Synthesis: Assess whether submitted URLs (${targetEntities.map((t) => t.name).join(", ")}) represent the same entity, related entities, or distinct subjects without merging conflicting identities`,
      );
    }
  }
  if (req.mode === "custom" && instruction) {
    const extras = [
      `Custom Focus — Scope & Definitions: Clarify how ${primaryEntity.name} defines or implements "${instruction.slice(0, 90)}"`,
      `Custom Focus — Quantitative Metrics: Pricing, limits, dates, or benchmarks tied to "${instruction.slice(0, 90)}"`,
      `Custom Focus — External Corroboration: Independent commentary and user feedback on "${instruction.slice(0, 90)}"`,
    ];
    topics.splice(1, 0, ...extras.slice(0, depth === "quick" ? 1 : depth === "standard" ? 2 : 3));
  }

  // Build entity-anchored search queries (strictly anchored to actual subjects, never hosting platforms)
  const anchor = primaryEntity.queryAnchor;
  const otherAnchor = secondEntity ? secondEntity.queryAnchor : "";
  const shortInstruction = instruction.replace(/[^\w\s$€£.-]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);

  // If multiple URLs in Combined Research appear to be personal/developer profiles, build entity-anchored profile queries
  const isPersonalTarget = ["person_profile", "person_or_org_profile", "creator_profile", "author_profile"].includes(primaryEntity.kind);
  const combinedProfileAnchor =
    relationship === "combined" && targetEntities.length > 1 && isPersonalTarget
      ? [...new Set(targetEntities.flatMap((te) => [te.name, ...(te.handle ? [te.handle] : [])]))]
          .slice(0, 3)
          .map((t) => `"${t}"`)
          .join(" ")
      : anchor;

  let queries: string[];
  if (sites.length > 1 && relationship === "compare") {
    // Independent comparison: ensure every submitted URL gets anchored queries + head-to-head comparison query
    queries = [
      ...targetEntities.map((te) => `${te.queryAnchor} ${req.mode === "product_pricing" ? "pricing features plans" : "overview capabilities strengths"}`),
      `${targetEntities.slice(0, 2).map((te) => te.queryAnchor).join(" vs ")} comparison differences`,
      `${primaryEntity.queryAnchor} ${secondEntity?.queryAnchor ?? ""} independent reviews limitations`,
    ];
  } else if (sites.length > 1 && relationship === "combined" && isPersonalTarget) {
    queries = [
      `${combinedProfileAnchor} developer projects portfolio`,
      ...targetEntities.map((te) => `${te.queryAnchor} public profile projects experience`),
      `${combinedProfileAnchor} open source repositories contributions`,
      `${combinedProfileAnchor} work experience education skills`,
    ];
  } else if (sites.length > 1 && relationship === "combined") {
    queries = [
      `${primaryEntity.queryAnchor} ${shortInstruction || "overview features capabilities"}`,
      ...targetEntities.slice(1).map((te) => `${te.queryAnchor} ${shortInstruction || "overview details"}`),
      ...def.queries.slice(1).map((q) =>
        q
          .replace(/\{e\}/g, anchor)
          .replace(/\{s\}/g, anchor)
          .replace(/\{d\}/g, primaryEntity.isPlatformHosted ? primaryEntity.name : primaryEntity.domain)
          .replace(/\{o\}/g, otherAnchor)
          .replace(/\{q\}/g, shortInstruction || "overview features pricing")
          .replace(/\s+/g, " ")
          .trim(),
      ),
    ];
  } else {
    queries = entityAdaptedQueries(
      req.mode,
      primaryEntityType,
      def,
      anchor,
      otherAnchor,
      primaryEntity.isPlatformHosted ? primaryEntity.name : primaryEntity.domain,
      shortInstruction,
    );
  }

  // If a business/commercial mode was chosen for a personal profile, NEVER query the hosting platform's business model!
  if (isPersonalTarget && ["business_model", "company_profile", "product_pricing"].includes(req.mode)) {
    queries = [
      `${combinedProfileAnchor} public profile projects work experience`,
      `${combinedProfileAnchor} startup company business ventures products`,
      ...targetEntities.map((te) => `${te.queryAnchor} portfolio repositories bio`),
    ];
  }

  if (req.mode === "comparison" && !secondEntity) {
    queries = [
      `${anchor} product features pricing overview`,
      `${anchor} vs top competitors comparison`,
      `${anchor} independent reviews strengths limitations`,
      `${anchor} enterprise security integrations`,
      `${anchor} latest updates pricing changes`,
    ];
  }
  if (a.interests?.trim()) {
    queries.splice(1, 0, `${anchor} ${a.interests.trim().slice(0, 70)}`);
  }
  if (a.competitors?.trim() && ["competitor", "swot", "positioning", "brand"].includes(req.mode)) {
    const firstComp = a.competitors.trim().split(/[,;]+/)[0]?.trim();
    if (firstComp) queries.splice(2, 0, `${anchor} vs "${firstComp}" comparison`);
  }

  const dedup = (x: string[]) => [...new Map(x.filter(Boolean).map((v) => [v.toLowerCase().replace(/\s+/g, " "), v])).values()];
  const e = req.plan ?? {};
  const b = BUDGETS[depth];
  const scopeAction = e.scopeAction ?? "merge";

  const chosenLength: ReportLengthId | undefined = req.reportLength
    ?? (a.detail ? (a.detail.toLowerCase() as ReportLengthId) : undefined);
  const lengthSpec = resolveReportLengthSpec(chosenLength, req.customLength);
  let plannedSections = selectModeSections(req.mode, primaryEntity, def, depth, instruction);
  if (sites.length > 1 && relationship === "compare" && !plannedSections.some((s) => /compar/i.test(s))) {
    plannedSections = [...plannedSections.slice(0, Math.max(3, plannedSections.length - 1)), "Side-by-Side Comparison Matrix"];
  }

  // ---- Canonical Research Objective Preservation & Merge ----
  // Build mode-default objectives with stable IDs, priorities, research questions, and section mappings.
  const defaultObjectives: ResearchObjective[] = dedup(topics).map((text, idx) => {
    const isUserPromptTopic = text.startsWith("Primary Focus:") || text.startsWith("Special Interest:") || text.startsWith("Named Competitors:");
    return {
      id: makeStableObjectiveId(isUserPromptTopic ? "obj_user" : "obj_mode", idx + 1, text),
      text,
      source: isUserPromptTopic ? "user_added" : "mode_default",
      priority: isUserPromptTopic || idx < 3 ? "high" : idx < 7 ? "medium" : "low",
      removed: false,
      questions: questionsForObjective(text, primaryEntity.name, primaryEntityType),
      sectionMapping: mapObjectiveToSections(text, plannedSections),
    };
  });

  const removedSet = new Set(e.removedObjectiveIds ?? []);
  let mergedObjectives: ResearchObjective[];

  if (scopeAction === "replace_scope" && (e.objectives?.length || e.topics?.length)) {
    // Explicit full scope replacement requested by caller
    mergedObjectives = (
      e.objectives?.map((o, i) => ({
        id: o.id || makeStableObjectiveId("obj_user", i + 1, o.text),
        text: o.text,
        source: o.source ?? ("user_added" as const),
        priority: o.priority ?? ("high" as const),
        removed: o.removed ?? false,
        questions: o.questions?.length ? o.questions : questionsForObjective(o.text, primaryEntity.name, primaryEntityType),
        sectionMapping: o.sectionMapping?.length ? o.sectionMapping : mapObjectiveToSections(o.text, plannedSections),
      })) ??
      (e.topics ?? []).map((t, i) => ({
        id: makeStableObjectiveId("obj_user", i + 1, t),
        text: t,
        source: "user_added" as const,
        priority: "high" as const,
        removed: false,
        questions: questionsForObjective(t, primaryEntity.name, primaryEntityType),
        sectionMapping: mapObjectiveToSections(t, plannedSections),
      }))
    ).filter((o) => !o.removed && !removedSet.has(o.id));
  } else {
    // Default SAFE MERGE: preserve original mode-specific objectives unless explicitly marked removed!
    const byId = new Map<string, ResearchObjective>();
    const byNorm = new Map<string, string>();

    for (const baseObj of defaultObjectives) {
      byId.set(baseObj.id, { ...baseObj, removed: removedSet.has(baseObj.id) });
      byNorm.set(normalizeTopicKey(baseObj.text), baseObj.id);
    }

    // Apply structured objective edits/additions/explicit removals when provided
    if (e.objectives?.length) {
      let userCounter = 1;
      for (const incoming of e.objectives) {
        const existingId = byId.has(incoming.id) ? incoming.id : byNorm.get(normalizeTopicKey(incoming.text));
        if (existingId) {
          const prev = byId.get(existingId)!;
          byId.set(existingId, {
            ...prev,
            text: incoming.text,
            source: incoming.text !== prev.text ? "user_edited" : (incoming.source ?? prev.source),
            priority: incoming.priority ?? prev.priority,
            removed: Boolean(incoming.removed) || removedSet.has(existingId),
            questions: incoming.questions?.length ? incoming.questions : questionsForObjective(incoming.text, primaryEntity.name, primaryEntityType),
            sectionMapping: incoming.sectionMapping?.length ? incoming.sectionMapping : mapObjectiveToSections(incoming.text, plannedSections),
          });
        } else if (!incoming.removed && !removedSet.has(incoming.id)) {
          const id = incoming.id || makeStableObjectiveId("obj_user", 100 + userCounter++, incoming.text);
          byId.set(id, {
            id,
            text: incoming.text,
            source: incoming.source && incoming.source !== "mode_default" ? incoming.source : "user_added",
            priority: incoming.priority ?? "high",
            removed: false,
            questions: incoming.questions?.length ? incoming.questions : questionsForObjective(incoming.text, primaryEntity.name, primaryEntityType),
            sectionMapping: incoming.sectionMapping?.length ? incoming.sectionMapping : mapObjectiveToSections(incoming.text, plannedSections),
          });
          byNorm.set(normalizeTopicKey(incoming.text), id);
        }
      }
    } else if (e.topics?.length) {
      // Backwards-compatible topics[] handling:
      // If caller sent a small subset (e.g. just ["Founders"] or 1-2 custom topics) without explicit replace_scope,
      // MERGE them into default objectives instead of silently discarding all mode-specific objectives!
      const incomingNorms = new Set(e.topics.map(normalizeTopicKey));
      const matchedDefaults = defaultObjectives.filter((o) => incomingNorms.has(normalizeTopicKey(o.text))).length;
      const looksLikeFullEditedPlan = matchedDefaults >= Math.min(3, Math.ceil(defaultObjectives.length * 0.4));

      if (looksLikeFullEditedPlan) {
        // User edited the full list (e.g. removed 1 item and added 1 item in PlanEditor)
        for (const baseObj of defaultObjectives) {
          if (!incomingNorms.has(normalizeTopicKey(baseObj.text))) {
            byId.set(baseObj.id, { ...baseObj, removed: true });
          }
        }
      }
      let extraIdx = 1;
      for (const t of e.topics) {
        const nk = normalizeTopicKey(t);
        if (!nk || byNorm.has(nk)) continue;
        const id = makeStableObjectiveId("obj_user", 100 + extraIdx++, t);
        byId.set(id, {
          id,
          text: t,
          source: "user_added",
          priority: "high",
          removed: false,
          questions: questionsForObjective(t, primaryEntity.name, primaryEntityType),
          sectionMapping: mapObjectiveToSections(t, plannedSections),
        });
        byNorm.set(nk, id);
      }
    }

    // Explicitly merge any `addedObjectives`
    if (e.addedObjectives?.length) {
      let addIdx = 1;
      for (const added of e.addedObjectives) {
        const nk = normalizeTopicKey(added);
        if (!nk || byNorm.has(nk)) continue;
        const id = makeStableObjectiveId("obj_user", 200 + addIdx++, added);
        byId.set(id, {
          id,
          text: added,
          source: "user_added",
          priority: "high",
          removed: false,
          questions: questionsForObjective(added, primaryEntity.name, primaryEntityType),
          sectionMapping: mapObjectiveToSections(added, plannedSections),
        });
        byNorm.set(nk, id);
      }
    }

    // If the user edited the top-level `objective` line to mention a specific extra topic (e.g. "founders")
    // that isn't covered yet, preserve all existing objectives AND merge the new topic!
    if (e.objective?.trim()) {
      const objLow = e.objective.toLowerCase();
      const defaultHeading = `${def.label} of ${primaryEntity.name}`.toLowerCase();
      const hasFoundersMention = /\b(founder|founders|co-founder|founding|history)\b/.test(objLow);
      const alreadyHasFounders = [...byId.values()].some(
        (o) => !o.removed && /\b(founder|founders|co-founder)\b/i.test(o.text),
      );
      if (hasFoundersMention && !alreadyHasFounders) {
        const text = `Founders & Founding History: ${e.objective.trim()}`;
        const id = makeStableObjectiveId("obj_user", 300, text);
        byId.set(id, {
          id,
          text,
          source: "user_added",
          priority: "high",
          removed: false,
          questions: questionsForObjective(text, primaryEntity.name, primaryEntityType),
          sectionMapping: mapObjectiveToSections(text, plannedSections),
        });
      } else if (
        !objLow.startsWith(defaultHeading) &&
        e.objective.trim().length >= 8 &&
        !byNorm.has(normalizeTopicKey(e.objective)) &&
        scopeAction === "add_objective"
      ) {
        const text = `User Objective: ${e.objective.trim()}`;
        const id = makeStableObjectiveId("obj_user", 301, text);
        byId.set(id, {
          id,
          text,
          source: "user_added",
          priority: "high",
          removed: false,
          questions: questionsForObjective(text, primaryEntity.name, primaryEntityType),
          sectionMapping: mapObjectiveToSections(text, plannedSections),
        });
      }
    }

    mergedObjectives = [...byId.values()];
  }

  const activeObjectives = mergedObjectives.filter((o) => !o.removed);
  const activeTopics = dedup(activeObjectives.map((o) => o.text)).slice(0, 35);

  // Preserve existing expected sections unless explicitly replaced/removed, and add mapped sections for newly added objectives!
  let finalSections: string[];
  if (scopeAction === "replace_scope" && e.sections?.length) {
    finalSections = dedup(e.sections);
  } else if (e.sections?.length) {
    const incomingLower = new Set(e.sections.map((s) => s.toLowerCase()));
    const matchesBase = plannedSections.filter((s) => incomingLower.has(s.toLowerCase())).length;
    // If caller passed only 1-2 extra sections (add_section), merge rather than wiping out plannedSections!
    finalSections =
      scopeAction === "add_section" || (matchesBase === 0 && e.sections.length <= 2)
        ? dedup([...plannedSections, ...e.sections])
        : dedup(e.sections);
  } else {
    finalSections = [...plannedSections];
  }
  if (e.addedSections?.length) {
    finalSections = dedup([...finalSections, ...e.addedSections]);
  }
  for (const obj of activeObjectives) {
    if (obj.source === "user_added") {
      for (const sec of obj.sectionMapping) {
        if (!finalSections.some((s) => s.toLowerCase() === sec.toLowerCase())) {
          finalSections.push(sec);
        }
      }
    }
  }
  finalSections = finalSections.slice(0, 25);

  // Build structured, objective-linked PlannedQueries (deduplicating overlapping queries so search slots aren't wasted!)
  const plannedQueries: PlannedQuery[] = [];
  const seenQueryKey = new Set<string>();
  const queryTokenSets: Set<string>[] = [];
  const queryTokens = (q: string) =>
    new Set(
      q
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, " ")
        .split(/\s+/)
        .filter((w) => w.length >= 3 && !["company", "official", "the", "and", "for"].includes(w)),
    );
  const queryOverlap = (a: Set<string>, b: Set<string>) => {
    if (!a.size || !b.size) return 0;
    let inter = 0;
    for (const x of a) if (b.has(x)) inter++;
    return inter / Math.min(a.size, b.size);
  };
  const pushPlanned = (pq: PlannedQuery) => {
    const key = pq.query.toLowerCase().replace(/\s+/g, " ").trim();
    if (!key || seenQueryKey.has(key)) return;
    const tks = queryTokens(key);
    // Merge/skip substantially overlapping queries (e.g. two nearly identical founder/history queries)
    const dupIdx = queryTokenSets.findIndex((existing) => queryOverlap(existing, tks) >= 0.62);
    if (dupIdx >= 0) {
      const target = plannedQueries[dupIdx];
      target.objectiveIds = [...new Set([...target.objectiveIds, ...pq.objectiveIds])];
      return;
    }
    seenQueryKey.add(key);
    queryTokenSets.push(tks);
    plannedQueries.push(pq);
  };

  // 1. User-added high-priority objectives get explicit targeted queries first (only when non-ambiguous OR when budget > 2 so core SWOT/mode queries aren't crowded out on Quick depth!)
  const objectiveClarifications = detectAmbiguousObjectives(activeObjectives, primaryEntity);
  const ambiguousIds = new Set(objectiveClarifications.map((c) => c.objectiveId).filter(Boolean));
  for (const obj of activeObjectives.filter((o) => o.source === "user_added")) {
    if (ambiguousIds.has(obj.id) && b.searches <= 2) continue;
    pushPlanned(buildObjectiveQuery(obj, primaryEntity));
  }

  // 2. Mode/entity queries linked to matching objectives
  const rawQueryStrings = e.searchQueries?.length ? dedup([...e.searchQueries, ...queries]) : dedup(queries);
  for (const qStr of rawQueryStrings) {
    const qLow = qStr.toLowerCase();
    const matchedObjIds = activeObjectives
      .filter((o) => {
        const w = normalizeTopicKey(o.text).split(" ").filter((t) => t.length >= 4);
        return w.some((t) => qLow.includes(t));
      })
      .map((o) => o.id);
    const primaryObj = activeObjectives.find((o) => matchedObjIds.includes(o.id)) ?? activeObjectives[0];
    pushPlanned({
      query: qStr,
      objectiveIds: matchedObjIds.length ? matchedObjIds.slice(0, 3) : primaryObj ? [primaryObj.id] : [],
      targetEntity: primaryEntity.name,
      researchQuestion: primaryObj?.questions[0] ?? qStr,
      intendedSourceCategory: classifyQuerySourceCategory(qStr),
    });
  }

  // 3. Fill remaining query slots from uncovered high/medium objectives up to budget.searches
  for (const obj of activeObjectives) {
    if (plannedQueries.length >= b.searches) break;
    if (plannedQueries.some((pq) => pq.objectiveIds.includes(obj.id))) continue;
    pushPlanned(buildObjectiveQuery(obj, primaryEntity));
  }

  const finalPlannedQueries = plannedQueries.slice(0, b.searches);
  const finalSearchQueries = finalPlannedQueries.map((pq) => pq.query);

  const budgetNotes: string[] = [];
  if (sites.length > b.pages) {
    budgetNotes.push(
      `Submitted ${sites.length} URLs exceed the ${depth} depth page cap (${b.pages} pages). Increase Research Depth to ensure full page coverage across every URL.`,
    );
  }
  if (sites.length > b.searches && (req.external ?? true)) {
    budgetNotes.push(
      `Submitted ${sites.length} URLs exceed the ${depth} depth search cap (${b.searches} searches). Increase Research Depth for dedicated external search queries per URL.`,
    );
  }
  if (isPersonalTarget && ["business_model", "company_profile", "product_pricing"].includes(req.mode)) {
    budgetNotes.push(
      `Subject is a personal public profile (${primaryEntity.name}) hosted on ${primaryEntity.hostPlatform ?? primaryEntity.domain}. Do NOT research ${primaryEntity.hostPlatform ?? primaryEntity.domain}'s corporate business model; if no documented business exists for ${primaryEntity.name}, disclose that limitation clearly and focus on publicly documented work/projects.`,
    );
  }

  const subjectLabel =
    sites.length > 1
      ? targetEntities.map((t) => t.name).join(" & ")
      : primaryEntity.isPlatformHosted
        ? `${primaryEntity.name} (${primaryEntity.hostPlatform})`
        : `${primaryEntity.name} (${primaryEntity.domain})`;

  const canonicalObjectiveLine =
    e.objective?.trim()
      ? e.objective.trim()
      : instruction
        ? `${def.label} of ${subjectLabel} (including: ${instruction})`
        : `${def.label} of ${subjectLabel}`;

  return {
    sessionId: req.sessionId,
    contextKey: req.contextKey,
    objective: canonicalObjectiveLine,
    mode: req.mode,
    modeLabel: def.label,
    sites,
    urlRelationship: sites.length > 1 ? relationship : undefined,
    targetSubject: userSubject || primaryEntity.name,
    targetEntities,
    entityProfileSummary: `${entityTypeLabel(primaryEntityType)} (${primaryEntity.domain})`,
    ...(objectiveClarifications.length ? { objectiveClarifications } : {}),
    suggestedMode,
    topics: activeTopics,
    objectives: mergedObjectives.slice(0, 40),
    plannedQueries: finalPlannedQueries,
    priorityCategories: def.categories,
    searchQueries: finalSearchQueries,
    sections: finalSections,
    budget: { ...b },
    options: { external: req.external ?? true, pdf: req.pdf ?? true },
    detail: lengthSpec.label,
    targetWords: { min: lengthSpec.minWords, max: lengthSpec.maxWords },
    notes: [
      a.audience ? `Audience: ${a.audience}` : "",
      `Report length target: ${lengthSpec.label} (evidence-permitting; never padded with unsupported filler)`,
      req.language && req.language !== "English" ? `Language: ${req.language}` : "",
      req.tone && req.tone !== "Neutral" ? `Writing tone: ${req.tone}` : "",
      sites.length > 1 ? `Multi-URL mode: ${URL_RELATIONSHIP_OPTIONS.find((o) => o.id === relationship)?.label ?? relationship}` : "",
      ...budgetNotes,
      def.disclaimer ?? "",
    ].filter(Boolean),
  };
}

const EXPLICIT_DOMAIN_RE = /\b([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.(?:com|org|net|io|ai|app|dev|co|gov|edu|xyz|me|tv|gg|cloud|tech|example))\b/gi;

function normalizeSiteIdentity(raw: string): string {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return "";
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const u = new URL(withScheme);
    const host = u.hostname.toLowerCase().replace(/^www\./, "");
    const path = u.pathname.replace(/\/+$/, "").toLowerCase();
    return `${host}${path}`;
  } catch {
    return trimmed.toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/+$/, "");
  }
}

/**
 * Validates that a research plan (or incoming Stage 2 edits) actually belongs to the submitted target URL(s).
 * Catches cross-session context leakage (e.g. a stale YouTube plan attached to grok.com, or github.com/alice
 * attached to github.com/bob) BEFORE displaying Stage 2 or initiating any availability probe/crawl/search.
 * Supports legitimate aliases, redirects, multi-website comparisons, and hosted profile display names.
 */
export function validatePlanEntityConsistency(
  submittedSites: string[],
  candidate: {
    sites?: string[];
    targetSubject?: string;
    objective?: string;
    targetEntities?: TargetEntity[];
    searchQueries?: string[];
  },
): { valid: true } | { valid: false; reasons: string[] } {
  const cleanSites = submittedSites.map((s) => s.trim()).filter(Boolean);
  if (!cleanSites.length) return { valid: true };

  const reasons: string[] = [];
  const expectedEntities = cleanSites.map((u) => resolveEntityInfo(u));
  const expectedIdentities = cleanSites.map(normalizeSiteIdentity);
  const expectedDomains = new Set(expectedEntities.map((e) => e.domain.toLowerCase()));
  const expectedDomainStems = new Set(
    expectedEntities.flatMap((e) => {
      const stem = e.domain.split(".")[0]?.toLowerCase() ?? "";
      return [
        e.name.toLowerCase(),
        ...(stem.length >= 2 ? [stem] : []),
        ...(e.handle ? [e.handle.toLowerCase()] : []),
        ...e.terms.map((t) => t.toLowerCase()),
        ...(e.hostPlatform ? [e.hostPlatform.toLowerCase()] : []),
      ];
    }),
  );

  // 1. Submitted URL set vs Plan URL set (distinguishes domains AND distinct paths on the same domain)
  if (candidate.sites && candidate.sites.length > 0) {
    const planIdentities = candidate.sites.map(normalizeSiteIdentity).filter(Boolean);
    const sameCount = planIdentities.length === expectedIdentities.length;
    const allMatch = sameCount && expectedIdentities.every((id) => planIdentities.includes(id));
    if (!allMatch) {
      reasons.push(`Plan target URLs (${planIdentities.join(", ")}) do not match current target URLs (${expectedIdentities.join(", ")})`);
    }
  }

  // 2. Resolved targetEntities domain & hosted path prefix check
  if (candidate.targetEntities && candidate.targetEntities.length > 0) {
    const planPrimary = candidate.targetEntities[0];
    const expPrimary = expectedEntities[0];
    if (planPrimary.domain.toLowerCase() !== expPrimary.domain.toLowerCase()) {
      reasons.push(`Plan primary entity domain (${planPrimary.domain}) does not match current target (${expPrimary.domain})`);
    } else if (
      (planPrimary.scopedPathPrefix ?? "").toLowerCase() !== (expPrimary.scopedPathPrefix ?? "").toLowerCase()
    ) {
      reasons.push(
        `Plan entity path (${planPrimary.scopedPathPrefix || "/"}) does not match current target path (${expPrimary.scopedPathPrefix || "/"})`,
      );
    }
  }

  // 3. Explicit foreign domain mention inside objective or targetSubject (e.g. "YouTube (youtube.com)" on grok.com)
  const headerText = `${candidate.targetSubject ?? ""} ${candidate.objective ?? ""}`;
  const foundDomains = [...headerText.matchAll(EXPLICIT_DOMAIN_RE)].map((m) => m[1].toLowerCase().replace(/^www\./, ""));
  for (const dom of foundDomains) {
    const matchesSubmitted = [...expectedDomains].some((ed) => ed === dom || ed.endsWith(`.${dom}`) || dom.endsWith(`.${ed}`));
    if (!matchesSubmitted) {
      reasons.push(`Plan objective/subject references foreign domain "${dom}" unrelated to ${expectedIdentities[0]}`);
      break;
    }
  }

  // 4. Stale unrelated targetSubject on a standalone website (non-platform-hosted)
  const rawSubject = (candidate.targetSubject ?? "").trim();
  const expPrimary = expectedEntities[0];
  if (rawSubject && !expPrimary.isPlatformHosted) {
    const subjLow = rawSubject.toLowerCase();
    const subjWords = subjLow.split(/[^a-z0-9]+/).filter((w) => w.length >= 2);
    const overlapsExpected =
      expectedDomainStems.has(subjLow) ||
      subjWords.some((w) => expectedDomainStems.has(w) || [...expectedDomainStems].some((s) => s.length >= 3 && (s.includes(w) || w.includes(s))));
    if (!overlapsExpected) {
      // Allow legitimate aliases when the objective or queries ALSO reference the submitted domain/entity;
      // reject when neither objective nor queries reference the current target (classic stale session leak like "YouTube" on grok.com)!
      const objAndQueriesLow = `${candidate.objective ?? ""} ${(candidate.searchQueries ?? []).join(" ")}`.toLowerCase();
      const mentionsExpected = [...expectedDomainStems].some((s) => s.length >= 3 && objAndQueriesLow.includes(s));
      if (!mentionsExpected) {
        reasons.push(`Plan subject "${rawSubject}" does not match current target "${expPrimary.name}" (${expPrimary.domain})`);
      }
    }
  }

  // 5. All search queries anchored to a foreign quoted entity with zero reference to any expected entity
  const queries = (candidate.searchQueries ?? []).filter((q) => q.trim().length > 0);
  if (queries.length >= 2) {
    const anyQueryMentionsExpected = queries.some((q) => {
      const ql = q.toLowerCase();
      return [...expectedDomainStems].some((s) => s.length >= 3 && ql.includes(s));
    });
    const quotedAnchors = queries
      .map((q) => /^"([^"]{2,50})"/.exec(q.trim())?.[1]?.toLowerCase())
      .filter((a): a is string => Boolean(a));
    if (!anyQueryMentionsExpected && quotedAnchors.length >= 2) {
      const foreignAnchor = quotedAnchors[0];
      const matchesSubj = rawSubject && foreignAnchor === rawSubject.toLowerCase() && expPrimary.isPlatformHosted;
      if (!matchesSubj) {
        reasons.push(`Plan search queries are anchored to "${quotedAnchors[0]}" instead of "${expPrimary.name}" (${expPrimary.domain})`);
      }
    }
  }

  return reasons.length === 0 ? { valid: true } : { valid: false, reasons };
}
