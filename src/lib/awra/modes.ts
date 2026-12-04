// Deterministic mode templates, entity-aware URL identification, query builder, length specs, and plan builder. Client-safe, zero network.
import {
  MODE_IDS,
  type DepthId,
  type EntityKind,
  type ModeId,
  type Plan,
  type ReportLengthId,
  type RequestInput,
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

/** Well-known product-domain to parent-company + product anchors so disambiguation works even before homepage scrape. */
const KNOWN_ENTITY_MAP: Record<string, { name: string; parent?: string; aliases?: string[] }> = {
  "chatgpt.com": { name: "ChatGPT", parent: "OpenAI", aliases: ["openai.com", "chat.openai.com"] },
  "openai.com": { name: "OpenAI", aliases: ["chatgpt.com"] },
  "claude.ai": { name: "Claude", parent: "Anthropic", aliases: ["anthropic.com"] },
  "gemini.google.com": { name: "Google Gemini", parent: "Google" },
  "gamma.app": { name: "Gamma", aliases: ["gamma.app"] },
  "perplexity.ai": { name: "Perplexity AI" },
  "cursor.com": { name: "Cursor", parent: "Anysphere" },
  "linear.app": { name: "Linear" },
  "notion.so": { name: "Notion", aliases: ["notion.com"] },
  "notion.com": { name: "Notion", aliases: ["notion.so"] },
  "vercel.com": { name: "Vercel" },
  "stripe.com": { name: "Stripe" },
  "figma.com": { name: "Figma" },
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
};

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
      isPlatformHosted: true,
      hostPlatform: opts.hostPlatform,
      handle,
      scopedPathPrefix: opts.scopedPathPrefix,
      ambiguous: opts.ambiguous,
      queryAnchor,
      terms: [...new Set(rawTerms)],
      excludedPlatformTerms: [...new Set(opts.excludedPlatformTerms.map((t) => t.toLowerCase()))],
    };
  };

  // 1. GitHub: github.com/{user} or github.com/{owner}/{repo}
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
      isPlatformHosted: true,
      hostPlatform: pubStem[0].toUpperCase() + pubStem.slice(1),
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
    const queryAnchor = known.parent && !userSubject ? `"${known.parent}" "${name}"` : `"${name}" (${domain})`;
    const terms = [name, ...(known.parent ? [known.parent] : []), domain, ...(known.aliases ?? [])]
      .map((x) => x.toLowerCase());
    return {
      url: parsed ? parsed.toString() : normalizedUrl,
      domain,
      name,
      kind: "website",
      isPlatformHosted: false,
      parent: known.parent,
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
  return {
    url: parsed ? parsed.toString() : normalizedUrl,
    domain,
    name,
    kind: "website",
    isPlatformHosted: false,
    parent,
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
      "Company Overview and History",
      "Products, Services, and Capabilities",
      "Target Audience and Market Positioning",
      "Business Model and Pricing",
      "Competitive Landscape and Differentiation",
      "Recent Developments and Milestones",
      "Strengths, Weaknesses, and Risks",
      "Strategic Conclusions and Outlook",
      "Founders, Leadership, and Geographic Footprint",
      "Funding, Scale, and Customer Traction",
      "Technology, Partnerships, and Ecosystem",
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
      "Product Overview and Core Architecture",
      "Main Capabilities and Feature Breakdown",
      "End-to-End Product Workflow",
      "Pricing Tiers and Packaging Matrix",
      "Billing Mechanics, Quotas, and Usage Limits",
      "Enterprise Controls, Security, and Add-Ons",
      "Integrations, APIs, and Export Fidelity",
      "Target Customer Fit by Tier",
      "Documented Strengths",
      "Product and Commercial Limitations",
      "Recent Feature Releases and Trajectory",
      "Competitive Alternatives and Price Positioning",
      "Total Cost and Buyer Considerations",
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
      "Target Entity Baseline and Market Category",
      "Direct and Adjacent Competitors",
      "Core Capability and Feature Comparison",
      "Workflow and User Experience Differences",
      "Pricing and Packaging Comparison",
      "Target Segment Fit Across Competitors",
      "Ecosystem, API, and Integration Breadth",
      "Enterprise Readiness and Trust Signals",
      "Competitive Advantages and Defensibility",
      "Competitive Vulnerabilities and Feature Gaps",
      "Customer Sentiment and Switching Drivers",
      "Market Positioning and White-Space Opportunities",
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
    categories: ["about", "products", "features", "pricing", "news", "case_studies"],
    objectives: [
      "Strengths: Differentiated product capabilities and core technical advantages",
      "Strengths: Pricing competitiveness, free-tier adoption, or self-serve onboarding",
      "Strengths: Brand recognition, market traction, and named customer proof",
      "Strengths: Ecosystem integrations, developer platform, or workflow speed",
      "Strengths: Team pedigree, backing, or R&D velocity",
      "Strengths: Security, compliance, or enterprise governance posture",
      "Weaknesses: Documented feature gaps, workflow constraints, or platform limits",
      "Weaknesses: Pricing friction, credit/quota restrictions, or opaque enterprise tiers",
      "Weaknesses: Customer-reported usability, reliability, or export/support complaints",
      "Weaknesses: Dependency on third-party models, platforms, or narrow use cases",
      "Weaknesses: Gaps in public transparency, documentation, or regional coverage",
      "Weaknesses: Brand confusion, complex packaging, or onboarding friction",
      "Opportunities: Expansion into enterprise, vertical workflows, or adjacent personas",
      "Opportunities: New API, platform ecosystem, or partnership distribution channels",
      "Opportunities: Monetization of advanced automation, collaboration, or compliance tiers",
      "Opportunities: International localization and underserved market segments",
      "Opportunities: Category tailwinds and enterprise adoption trends",
      "Opportunities: Addressing top competitor pain points documented in reviews",
      "Threats: Intense competition from incumbents and well-funded startups",
      "Threats: Feature bundling by hyperscalers or foundational platform providers",
      "Threats: Price compression and commoditization of core capabilities",
      "Threats: Regulatory, privacy, IP, or enterprise security scrutiny",
      "Threats: Platform/API supply risk and shifting underlying technology costs",
      "Threats: Low switching costs or buyer consolidation of point tools",
    ],
    queries: [
      "{e} product strengths advantages capabilities customer traction",
      "{e} reviews complaints limitations weaknesses gaps",
      "{e} roadmap expansion new features market growth",
      "{e} competitors market threats risks regulation",
      "{e} latest announcements strategic updates",
    ],
    sections: [
      "Entity and Market Context",
      "Core Strengths — Product and Technology",
      "Core Strengths — Market Traction and Brand",
      "Internal Weaknesses — Product and UX Constraints",
      "Internal Weaknesses — Commercial and Packaging Friction",
      "Market Opportunities — Product and Segment Expansion",
      "Market Opportunities — Ecosystem and Monetization",
      "External Threats — Competitive and Bundling Pressure",
      "External Threats — Regulatory, Cost, and Platform Risks",
      "Cross-Quadrant SWOT Synthesis Matrix",
      "Strategic Priorities Implied by Evidence",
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
      "{e} brand identity positioning value proposition target audience",
      "{e} brand history naming product ecosystem tiers",
      "{e} public reputation customer perception reviews trust",
      "{e} vs competitors brand differentiation market perception",
      "{e} latest brand announcements controversies news",
    ],
    sections: [
      "Brand Overview and Identity Architecture",
      "Brand History and Evolution",
      "Visual Identity and Design Language",
      "Brand Voice, Tone, and Messaging Hierarchy",
      "Market Positioning and Core Value Proposition",
      "Target Audiences and Persona Alignment",
      "Brand Personality and Narrative Themes",
      "Product Ecosystem and Tier Naming Strategy",
      "Pricing Positioning and Perceived Value",
      "Trust Signals, Safety, and Institutional Credibility",
      "Public Reputation and Customer Perception",
      "Distribution Channels and Brand Touchpoints",
      "Competitive Brand Comparison and Differentiation",
      "Brand Consistency, Strengths, Weaknesses, and Risks",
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
      "Entity Ownership and Business Transparency",
      "Contact Information and Support Accountability",
      "Published Legal, Privacy, and Data-Handling Policies",
      "Billing, Renewal, and Refund Transparency",
      "Security, Compliance, and Operational Disclosures",
      "Independent Reputation and Third-Party Reviews",
      "Publicly Documented Complaints and Risk Signals",
      "Positive Trust Signals vs Information Gaps",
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
  quick: { pages: 3, searches: 1, aiAttempts: 2, pdfs: 1 },
  standard: { pages: 8, searches: 3, aiAttempts: 3, pdfs: 2 },
  deep: { pages: 15, searches: 5, aiAttempts: 5, pdfs: 4 },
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
  entityHint?: { org?: string; title?: string; h1?: string; profileName?: string },
  extraEntityHints?: Record<string, { org?: string; title?: string; h1?: string; profileName?: string }>,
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
      userSubject: idx === 0 && userSubject ? userSubject : undefined,
    });
  });

  const primaryEntity = targetEntities[0];
  const secondEntity = targetEntities[1] ?? null;
  const suggestedMode = detectProfileSuggestion(sites, req.mode);

  const instruction = (req.question || a.objective || "").trim();
  const baseObjectives = def.objectives.slice(0, OBJECTIVE_TARGETS[depth]);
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
    queries = def.queries
      .map((q) =>
        q
          .replace(/\{e\}/g, anchor)
          .replace(/\{s\}/g, anchor)
          .replace(/\{d\}/g, primaryEntity.isPlatformHosted ? primaryEntity.name : primaryEntity.domain)
          .replace(/\{o\}/g, otherAnchor)
          .replace(/\{q\}/g, shortInstruction || "overview features pricing")
          .replace(/\s+/g, " ")
          .trim(),
      )
      .filter((q) => !q.includes("{o}") && (!secondEntity ? !/\s+vs\s+$/i.test(q) : true));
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

  const chosenLength: ReportLengthId | undefined = req.reportLength
    ?? (a.detail ? (a.detail.toLowerCase() as ReportLengthId) : undefined);
  const lengthSpec = resolveReportLengthSpec(chosenLength, req.customLength);
  let plannedSections = def.sections.slice(0, SECTION_TARGETS[depth]);
  if (sites.length > 1 && relationship === "compare" && !plannedSections.some((s) => /compar/i.test(s))) {
    plannedSections = [...plannedSections.slice(0, Math.max(3, plannedSections.length - 1)), "Side-by-Side Comparison Matrix"];
  }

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

  return {
    objective: e.objective ?? (instruction || `${def.label} of ${subjectLabel}`),
    mode: req.mode,
    modeLabel: def.label,
    sites,
    urlRelationship: sites.length > 1 ? relationship : undefined,
    targetSubject: userSubject || primaryEntity.name,
    targetEntities,
    suggestedMode,
    topics: dedup(e.topics ?? topics).slice(0, 35),
    priorityCategories: def.categories,
    searchQueries: dedup(e.searchQueries ?? queries).slice(0, b.searches),
    sections: dedup(e.sections ?? plannedSections).slice(0, 25),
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
