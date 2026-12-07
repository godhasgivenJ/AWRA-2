import { modeDef, questionsForObjective } from "../modes.ts";
import type {
  Conflict,
  EvidenceMatrixEntry,
  Plan,
  RelevanceOutcome,
  ResearchObjective,
  TargetEntity,
} from "../schema.ts";
import { detectInvalidContent, type ResearchSource } from "./source.ts";
import { scoreSearchResultRelevance } from "./search.ts";

export type Passage = {
  id: string;
  sourceId: string;
  text: string;
  kind: "table" | "price" | "figure" | "date" | "text";
  score: number;
};
export type StatementClass = "official" | "independent" | "community" | "search_snippet";

const STOP = new Set(
  "the and for with that this from your have will are what which about into their there them they been more than also such only other some very when where while does were how who its our can not all any".split(
    " ",
  ),
);
/** Generic nouns that must NOT count as specific question-answering evidence on their own. */
const GENERIC_DOMAIN_WORDS = new Set(
  "brand company platform website product products service services official public users customers system strategy analysis overview details information features".split(
    " ",
  ),
);
const tokens = (s: string) => (s.toLowerCase().match(/[a-z0-9$€£%]{3,}/g) ?? []).filter((t) => !STOP.has(t));
const specificTokens = (s: string, entityTerms: Set<string>) =>
  tokens(s).filter((t) => !GENERIC_DOMAIN_WORDS.has(t) && !entityTerms.has(t));
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const CUR = /(?:US\$|\$|€|£|₹|\b(?:USD|EUR|GBP|INR)\s?)\d/;
const DATE_RE = /\b(?:(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+\d{1,2},?\s+(?:19|20)\d{2}|(?:19|20)\d{2})\b/g;
const NUM_RE = /\b\d[\d,.]*\s?(?:%|\/\s?5|out of 5|stars?|million|billion|thousand|k\b|users?|developers?|customers?|employees?|reviews?)\b/gi;

const BOILERPLATE_NOISE =
  /\b(?:we use cookies|by clicking accept|cookie preferences|privacy preference center|skip to main content|all rights reserved|terms of use and privacy policy|subscribe to our newsletter|sign up for free today)\b/i;

export const isOfficial = (s: ResearchSource, domains: string[]) => {
  if (s.ownership) {
    return (
      s.ownership === "TARGET_OFFICIAL" ||
      s.ownership === "OFFICIAL_DOCUMENTATION" ||
      s.ownership === "PARENT_COMPANY_OFFICIAL"
    );
  }
  return domains.some((d) => s.domain === d || s.domain.endsWith("." + d));
};

export function statementClass(s: ResearchSource, domains: string[]): StatementClass {
  if (s.completeness === "search_snippet_only") return "search_snippet";
  if (isOfficial(s, domains)) return "official";
  if (s.ownership === "COMMUNITY_CONTENT" || s.ownership === "USER_GENERATED_REPOSITORY" || s.type === "community_discussion") {
    return "community";
  }
  return "independent";
}

/** Expands objective keywords with domain-general semantic synonyms (never entity-specific hardcoded facts). */
function expandedObjectiveTerms(objText: string, questions: string[]): Set<string> {
  const base = new Set(tokens([objText, ...questions].join(" ")));
  const low = objText.toLowerCase();
  const add = (words: string[]) => words.forEach((w) => base.add(w));
  if (/\b(founder|founders|co-founder|founding|history|origin|acquisition)\b/.test(low)) {
    add(["founded", "founder", "founders", "co-founder", "cofounder", "established", "launched", "created", "acquired", "acquisition", "headquarters", "origin", "history", "ceo"]);
  }
  if (/\b(visual|brand guide|guidelines|logo|typography|color|mascot|design)\b/.test(low)) {
    add(["logo", "logos", "wordmark", "mark", "mascot", "typography", "font", "typeface", "color", "colors", "palette", "brand", "guideline", "guidelines", "visual", "design", "icon"]);
  }
  if (/\b(voice|tone|messaging|tagline|narrative|personality)\b/.test(low)) {
    add(["voice", "tone", "messaging", "tagline", "headline", "mission", "narrative", "editorial", "brand", "positioning"]);
  }
  if (/\b(customer|perception|reputation|review|sentiment|feedback|complaint)\b/.test(low)) {
    add(["review", "reviews", "rating", "stars", "customer", "customers", "users", "praise", "complaint", "complaints", "support", "sentiment", "trustpilot", "capterra", "perception", "feedback"]);
  }
  if (/\b(pricing|plans|tiers|billing|monetization|business model)\b/.test(low)) {
    add(["pricing", "price", "plan", "plans", "tier", "tiers", "free", "pro", "team", "enterprise", "month", "annual", "seat", "revenue"]);
  }
  if (/\b(competitor|alternative|differentiation|positioning)\b/.test(low)) {
    add(["competitor", "competitors", "alternative", "alternatives", "versus", "compare", "differentiation", "market", "leader"]);
  }
  return base;
}

export function activeObjectivesOf(plan: Plan): ResearchObjective[] {
  if (plan.objectives?.length) {
    const active = plan.objectives.filter((o) => !o.removed);
    if (active.length) return active;
  }
  const entityName = plan.targetEntities?.[0]?.name ?? plan.targetSubject ?? plan.sites?.[0] ?? "the target";
  return (plan.topics ?? []).map((text, idx) => ({
    id: `obj_${idx + 1}`,
    text,
    source: "mode_default" as const,
    priority: idx < 3 ? ("high" as const) : ("medium" as const),
    removed: false,
    questions: questionsForObjective(text, entityName),
    sectionMapping: [],
  }));
}

export type SourceRelevanceDecision = {
  sourceId: string;
  url: string;
  outcome: RelevanceOutcome;
  reason: string;
  entityScore: number;
  objectiveHits: number;
};

/**
 * Five-dimension deterministic source relevance filter:
 * A. Entity relevance | B. Objective relevance | C. Ownership appropriateness | D. Content validity | E. Evidence usefulness.
 * Rejects OFF_TOPIC and INVALID_CONTENT sources cleanly from synthesis while recording reasons.
 */
export function evaluateSourceRelevance(
  s: ResearchSource,
  targetEntities: TargetEntity[],
  plan?: Plan,
): SourceRelevanceDecision {
  // D. Content validity (dead pages, soft-404 "Page gone", login walls, CAPTCHA, empty/nav-only shells)
  const validity = detectInvalidContent({
    title: s.title,
    text: s.text,
    url: s.url,
    completeness: s.completeness,
  });
  if (validity.invalid) {
    return {
      sourceId: s.id,
      url: s.url,
      outcome: "INVALID_CONTENT",
      reason: validity.reason ?? "Invalid or non-substantive page content",
      entityScore: -10,
      objectiveHits: 0,
    };
  }

  // C. Ownership & document-purpose appropriateness:
  // 1) Arbitrary user repositories on GitHub/GitLab are NEVER authoritative for corporate/brand research.
  // 2) First-party sample/template/skill repositories (e.g. awesome-copilot/skills/...) are NOT corporate strategy docs!
  if (s.ownership === "USER_GENERATED_REPOSITORY") {
    return {
      sourceId: s.id,
      url: s.url,
      outcome: "OFF_TOPIC",
      reason: `User-generated repository (${s.hostingDomain}/${s.contentAuthor ?? "user"}) is not authoritative for the target entity`,
      entityScore: -9,
      objectiveHits: 0,
    };
  }
  if (s.documentPurpose === "sample_or_template_repo") {
    return {
      sourceId: s.id,
      url: s.url,
      outcome: "OFF_TOPIC",
      reason: `Sample, template, or skill repository (${s.url}) is not corporate branding or strategy evidence`,
      entityScore: -9,
      objectiveHits: 0,
    };
  }
  if (s.authorityTier === "suspicious" && s.origin !== "user_provided") {
    return {
      sourceId: s.id,
      url: s.url,
      outcome: "OFF_TOPIC",
      reason: `Suspicious or domain-mismatched low-authority source (${s.authorityNotes?.join("; ") || s.domain})`,
      entityScore: -8,
      objectiveHits: 0,
    };
  }

  // User-provided valid pages are directly relevant
  if (s.origin === "user_provided") {
    return {
      sourceId: s.id,
      url: s.url,
      outcome: "DIRECTLY_RELEVANT",
      reason: "User-provided target URL with valid content",
      entityScore: 14,
      objectiveHits: 3,
    };
  }

  // A. Entity relevance
  const nonPlatformDomains = targetEntities.filter((e) => !e.isPlatformHosted).map((e) => e.domain);
  const terms = [...new Set(targetEntities.flatMap((e) => e.terms))];
  const entityScore = scoreSearchResultRelevance(
    { title: s.title, url: s.url, domain: s.domain, snippet: s.text.slice(0, 900) },
    nonPlatformDomains,
    terms,
    targetEntities,
  );
  if (entityScore <= 0) {
    return {
      sourceId: s.id,
      url: s.url,
      outcome: "OFF_TOPIC",
      reason: "Does not clearly discuss the target entity or matched off-topic/platform noise",
      entityScore,
      objectiveHits: 0,
    };
  }

  // B. Objective relevance
  const objectives = plan ? activeObjectivesOf(plan) : [];
  const docTokens = new Set(tokens(`${s.title} ${s.text.slice(0, 2400)}`));
  let objectiveHits = 0;
  for (const obj of objectives) {
    const oTerms = expandedObjectiveTerms(obj.text, obj.questions);
    let matches = 0;
    for (const t of oTerms) if (docTokens.has(t)) matches++;
    if (matches >= 2) objectiveHits++;
  }

  // E. Evidence usefulness (concrete factual substance vs generic filler)
  const hasConcreteFacts =
    DATE_RE.test(s.text) ||
    NUM_RE.test(s.text) ||
    CUR.test(s.text) ||
    s.text.length >= 260 ||
    s.ownership === "CUSTOMER_REVIEW" ||
    s.ownership === "OFFICIAL_DOCUMENTATION";
  DATE_RE.lastIndex = 0;
  NUM_RE.lastIndex = 0;

  if (
    s.ownership === "TARGET_OFFICIAL" ||
    s.ownership === "OFFICIAL_DOCUMENTATION" ||
    s.ownership === "PARENT_COMPANY_OFFICIAL"
  ) {
    if (objectiveHits >= 1 || entityScore >= 10) {
      return {
        sourceId: s.id,
        url: s.url,
        outcome: "DIRECTLY_RELEVANT",
        reason: `Authoritative ${s.ownership.toLowerCase().replace(/_/g, " ")} source aligned with ${Math.max(1, objectiveHits)} objective(s)`,
        entityScore,
        objectiveHits,
      };
    }
    return {
      sourceId: s.id,
      url: s.url,
      outcome: "SUPPORTING_CONTEXT",
      reason: "Official entity page providing general background context",
      entityScore,
      objectiveHits,
    };
  }

  if (s.ownership === "CUSTOMER_REVIEW" && entityScore >= 4) {
    return {
      sourceId: s.id,
      url: s.url,
      outcome: "DIRECTLY_RELEVANT",
      reason: `Independent customer review source (${s.publisher}) relevant to reputation/perception`,
      entityScore,
      objectiveHits: Math.max(1, objectiveHits),
    };
  }

  if ((s.ownership === "THIRD_PARTY_REPORTING" || s.ownership === "THIRD_PARTY_ANALYSIS") && entityScore >= 4) {
    if (objectiveHits >= 1 && hasConcreteFacts) {
      return {
        sourceId: s.id,
        url: s.url,
        outcome: "DIRECTLY_RELEVANT",
        reason: `Independent ${s.ownership === "THIRD_PARTY_REPORTING" ? "reporting" : "analysis"} (${s.publisher}) addressing ${objectiveHits} objective(s)`,
        entityScore,
        objectiveHits,
      };
    }
    return {
      sourceId: s.id,
      url: s.url,
      outcome: hasConcreteFacts ? "SUPPORTING_CONTEXT" : "LOW_RELEVANCE",
      reason: hasConcreteFacts
        ? `Third-party source (${s.publisher}) providing supporting context`
        : "Weak factual specificity or indirect coverage of planned objectives",
      entityScore,
      objectiveHits,
    };
  }

  if (entityScore >= 5 && objectiveHits >= 1 && hasConcreteFacts) {
    return {
      sourceId: s.id,
      url: s.url,
      outcome: "SUPPORTING_CONTEXT",
      reason: `Public source (${s.publisher}) aligned with ${objectiveHits} objective(s)`,
      entityScore,
      objectiveHits,
    };
  }

  if (entityScore <= 2 && objectiveHits === 0) {
    return {
      sourceId: s.id,
      url: s.url,
      outcome: "OFF_TOPIC",
      reason: "Incidental mention with zero objective alignment",
      entityScore,
      objectiveHits,
    };
  }

  return {
    sourceId: s.id,
    url: s.url,
    outcome: "LOW_RELEVANCE",
    reason: "Limited objective alignment or secondary community context",
    entityScore,
    objectiveHits,
  };
}

/**
 * Multi-criteria source filter applied before synthesis.
 * Rejects OFF_TOPIC and INVALID_CONTENT sources cleanly while stamping every source with its outcome & reason.
 */
export function filterRelevantSources(
  sources: ResearchSource[],
  targetEntities: TargetEntity[],
  plan?: Plan,
): {
  relevant: ResearchSource[];
  rejected: ResearchSource[];
  invalid: ResearchSource[];
  offTopic: ResearchSource[];
  decisions: SourceRelevanceDecision[];
} {
  const relevant: ResearchSource[] = [];
  const rejected: ResearchSource[] = [];
  const invalid: ResearchSource[] = [];
  const offTopic: ResearchSource[] = [];
  const decisions: SourceRelevanceDecision[] = [];
  const seenHashes = new Set<string>();

  for (const s of sources) {
    const decision = evaluateSourceRelevance(s, targetEntities, plan);
    decisions.push(decision);
    s.relevanceOutcome = decision.outcome;
    s.relevanceReason = decision.reason;

    if (decision.outcome === "INVALID_CONTENT") {
      invalid.push(s);
      rejected.push(s);
      continue;
    }
    if (decision.outcome === "OFF_TOPIC") {
      offTopic.push(s);
      rejected.push(s);
      continue;
    }

    const hashKey = s.contentHash ?? `${s.canonicalUrl}|${s.text.slice(0, 120)}`;
    if (seenHashes.has(hashKey) && s.origin !== "user_provided") {
      offTopic.push(s);
      rejected.push(s);
      continue;
    }
    seenHashes.add(hashKey);
    relevant.push(s);
  }

  // Sort directly relevant & higher-authority sources ahead of low-authority/supporting sources
  const rankOutcome: Record<RelevanceOutcome, number> = {
    DIRECTLY_RELEVANT: 3,
    SUPPORTING_CONTEXT: 2,
    LOW_RELEVANCE: 1,
    OFF_TOPIC: 0,
    INVALID_CONTENT: 0,
  };
  const rankAuth: Record<string, number> = { primary: 4, high: 3, standard: 2, low: 1, suspicious: 0 };
  relevant.sort(
    (a, b) =>
      rankOutcome[b.relevanceOutcome ?? "SUPPORTING_CONTEXT"] -
        rankOutcome[a.relevanceOutcome ?? "SUPPORTING_CONTEXT"] ||
      (rankAuth[b.authorityTier ?? "standard"] ?? 2) - (rankAuth[a.authorityTier ?? "standard"] ?? 2),
  );

  // Prevent low-authority thin SEO/template snippet farms from crowding out primary & authoritative sources
  const strongCount = relevant.filter(
    (s) => s.authorityTier !== "low" && s.authorityTier !== "suspicious",
  ).length;
  if (strongCount >= 3) {
    const capped: ResearchSource[] = [];
    let lowSnippetCount = 0;
    for (const s of relevant) {
      if (s.authorityTier === "low" && s.completeness === "search_snippet_only" && s.origin !== "user_provided") {
        if (lowSnippetCount >= 2) {
          s.relevanceOutcome = "LOW_RELEVANCE";
          s.relevanceReason = "Capped thin SEO/aggregator snippet because stronger primary or independent sources were collected";
          rejected.push(s);
          continue;
        }
        lowSnippetCount++;
      }
      capped.push(s);
    }
    return { relevant: capped, rejected, invalid, offTopic, decisions };
  }

  return { relevant, rejected, invalid, offTopic, decisions };
}

/**
 * Deterministic evidence selection organized around active research objectives and diverse source ownership.
 * Guarantees every active objective and every high-value source (including customer reviews, official brand
 * docs, and independent reporting) receives fair representation without letting one verbose page crowd out others.
 */
export function buildEvidence(
  sources: ResearchSource[],
  plan: Plan,
  question: string,
  maxChars: number,
  maxPerSource: number,
): Passage[] {
  const objectives = activeObjectivesOf(plan);
  const objTermSets = objectives.map((o) => expandedObjectiveTerms(o.text, o.questions));
  const globalTerms = new Set(
    tokens([
      ...objectives.map((o) => o.text),
      ...objectives.flatMap((o) => o.questions),
      question,
      plan.objective,
      ...modeDef(plan.mode).objectives,
    ].join(" ")),
  );
  const seen = new Set<string>();
  const all: (Passage & { order: number; objHits: number[]; ownership: ResearchSource["ownership"] })[] = [];
  let order = 0;

  for (const s of sources) {
    const bodyStartCount = all.length;
    const bodyTextLow = s.text.toLowerCase();
    const bodyTokenSet = new Set(tokens(s.text));

    let heading = "";
    for (const raw of s.text.split("\n")) {
      let line = raw.trim();
      if (!line) continue;
      if (line.startsWith("#")) {
        heading = line.replace(/^#+\s*/, "").slice(0, 120);
        continue;
      }
      const table = line.startsWith("[table]");
      line = line.replace(/^- /, "").replace(/^\[table\]\s*/, "").replace(/\s+/g, " ").trim().slice(0, 520);
      if (line.length < 22 || BOILERPLATE_NOISE.test(line)) continue;
      if (!table && (line.match(/\|/g)?.length ?? 0) >= 4 && line.length < 180) continue;

      const key = norm(line);
      if (key.length < 16 || seen.has(key)) continue;
      seen.add(key);

      const text =
        heading && !table && !line.toLowerCase().startsWith(heading.toLowerCase())
          ? `${heading}: ${line}`
          : line;
      const tk = tokens(text);
      const hit = tk.filter((t) => globalTerms.has(t)).length;
      const objHits: number[] = [];
      for (let oi = 0; oi < objTermSets.length; oi++) {
        const hitCount = tk.filter((t) => objTermSets[oi].has(t)).length;
        if (hitCount >= (objectives[oi].source === "user_added" ? 1 : 2)) objHits.push(oi);
      }

      const kind = table
        ? "table"
        : CUR.test(line)
          ? "price"
          : /\b\d[\d,.]*\s?(%|\/\s?5|stars?|k\b|m\b|million|billion|users|customers|employees|developers|reviews|ms|gb|tb|credits?|tokens?|requests?)\b/i.test(
                line,
              )
            ? "figure"
            : /\b(19|20)\d{2}\b/.test(line)
              ? "date"
              : "text";

      const kindBonus = kind === "price" ? 4 : kind === "table" ? 3 : kind === "figure" ? 3 : kind === "date" ? 2 : 0;
      const ownershipBonus =
        s.ownership === "OFFICIAL_DOCUMENTATION"
          ? 2.2
          : s.ownership === "CUSTOMER_REVIEW"
            ? 2.2
            : s.ownership === "THIRD_PARTY_REPORTING" || s.ownership === "THIRD_PARTY_ANALYSIS"
              ? 1.8
              : s.ownership === "PARENT_COMPANY_OFFICIAL"
                ? 1.5
                : 0.5;
      const recencyBonus = s.publishedDate && Date.now() - Date.parse(s.publishedDate) < 365 * 864e5 ? 1 : 0;
      const userObjBonus = objHits.some((oi) => objectives[oi]?.source === "user_added") ? 3.5 : 0;
      const score = Math.min(hit, 7) * 1.7 + kindBonus + ownershipBonus + recencyBonus + userObjBonus;
      all.push({ id: "", sourceId: s.id, text, kind, score, order: order++, objHits, ownership: s.ownership });
    }

    // Emit attributable page metadata passages AFTER body lines only when they add distinct wording
    // (e.g. a hero tagline or meta description not already in extracted body text) or when body is empty.
    const bodyPassagesAdded = all.length - bodyStartCount;
    const addMetadataLine = (label: "title" | "description", rawMeta?: string) => {
      const cleaned = (rawMeta ?? "").replace(/\s+/g, " ").trim().slice(0, 320);
      if (cleaned.length < 18) return;
      if (/^(home|welcome|index|untitled|medium|github|login|sign in)$/i.test(cleaned)) return;
      if (cleaned.toLowerCase() === s.domain.toLowerCase()) return;
      const key = norm(cleaned);
      if (key.length < 14 || seen.has(key)) return;
      const novelTokens = tokens(cleaned).filter((t) => !bodyTokenSet.has(t));
      const alreadyInBody = bodyTextLow.includes(cleaned.toLowerCase());
      if (bodyPassagesAdded > 0 && (alreadyInBody || novelTokens.length < 2)) return;
      seen.add(key);
      const text = `[Page metadata — ${label}]: ${cleaned}`;
      const tk = tokens(text);
      const hit = tk.filter((t) => globalTerms.has(t)).length;
      const objHits: number[] = [];
      for (let oi = 0; oi < objTermSets.length; oi++) {
        if (tk.filter((t) => objTermSets[oi].has(t)).length >= 2) objHits.push(oi);
      }
      const metaBonus = s.ownership === "TARGET_OFFICIAL" || s.ownership === "OFFICIAL_DOCUMENTATION" ? 2.6 : 0.8;
      all.push({
        id: "",
        sourceId: s.id,
        text,
        kind: "text",
        score: Math.min(hit, 5) * 1.4 + metaBonus,
        order: order++,
        objHits,
        ownership: s.ownership,
      });
    };

    if (s.completeness !== "search_snippet_only" || s.origin === "user_provided") {
      addMetadataLine("title", s.title);
      if (s.metaDescription) addMetadataLine("description", s.metaDescription);
    }
  }

  const picked = new Set<number>();
  let chars = 0;
  const perCount = new Map<string, number>();
  const perChars = new Map<string, number>();
  const objCovered = new Array<number>(objectives.length).fill(0);
  const maxCharsPerSource = sources.length >= 4 ? Math.max(2_200, Math.floor(maxChars * 0.25)) : maxChars;

  const ranked = [...all].sort((a, b) => b.score - a.score || a.order - b.order);
  const canTake = (p: (typeof all)[number]) =>
    !picked.has(p.order) &&
    (perCount.get(p.sourceId) ?? 0) < maxPerSource &&
    (perChars.get(p.sourceId) ?? 0) + p.text.length <= maxCharsPerSource &&
    chars + p.text.length <= maxChars;
  const take = (p: (typeof all)[number]) => {
    picked.add(p.order);
    chars += p.text.length;
    perCount.set(p.sourceId, (perCount.get(p.sourceId) ?? 0) + 1);
    perChars.set(p.sourceId, (perChars.get(p.sourceId) ?? 0) + p.text.length);
    for (const oi of p.objHits) objCovered[oi]++;
  };

  // Pass 1: High-priority & user-added objectives get up to 2 strongest passages first so they are never drowned out
  const orderedObjectiveIndices = objectives
    .map((o, i) => ({ i, prio: o.source === "user_added" ? 3 : o.priority === "high" ? 2 : o.priority === "medium" ? 1 : 0 }))
    .sort((a, b) => b.prio - a.prio || a.i - b.i)
    .map((x) => x.i);

  for (const oi of orderedObjectiveIndices) {
    const quota = objectives[oi].source === "user_added" || objectives[oi].priority === "high" ? 2 : 1;
    while (objCovered[oi] < quota) {
      const match = ranked.find((p) => p.objHits.includes(oi) && canTake(p));
      if (!match) break;
      take(match);
    }
  }

  // Pass 2: Represent every relevant source (including customer reviews & official docs) with at least 1 passage
  for (const s of sources) {
    if ((perCount.get(s.id) ?? 0) > 0) continue;
    const best = ranked.find((p) => p.sourceId === s.id && chars + p.text.length <= maxChars);
    if (best && !picked.has(best.order)) take(best);
  }

  // Pass 3: Round-robin second pass across objectives with < 2 passages
  for (const oi of orderedObjectiveIndices) {
    if (objCovered[oi] >= 2) continue;
    const match = ranked.find((p) => p.objHits.includes(oi) && canTake(p));
    if (match) take(match);
  }

  // Pass 4: Fill remaining evidence budget with highest-density passages under per-source diversity caps
  for (const p of ranked) {
    if (!canTake(p)) continue;
    if (p.score <= 0 && picked.size >= 10) continue;
    take(p);
  }

  return all
    .filter((p) => picked.has(p.order))
    .sort((a, b) => a.order - b.order)
    .map((p, i) => ({
      id: `e${i + 1}`,
      sourceId: p.sourceId,
      text: p.text,
      kind: p.kind,
      score: Math.round(p.score * 10) / 10,
    }));
}

/**
 * Objective-based Research Evidence Matrix with question-level answerability scoring.
 * Evaluates whether assigned passages genuinely answer each objective's specific questions (excluding generic
 * entity/domain noise), tracks source independence & evidence strength, and prevents cross-topic padding.
 */
export function buildEvidenceMatrix(
  passages: Passage[],
  sources: ResearchSource[],
  plan: Plan,
  conflicts: Conflict[] = [],
): EvidenceMatrixEntry[] {
  const objectives = activeObjectivesOf(plan);
  const srcById = new Map(sources.map((s) => [s.id, s]));
  const entityTerms = new Set(
    (plan.targetEntities ?? []).flatMap((te) => [te.name.toLowerCase(), ...te.terms.map((t) => t.toLowerCase())]),
  );
  const passageItems = passages.map((p) => ({
    p,
    tks: new Set(tokens(p.text)),
    specTks: new Set(specificTokens(p.text, entityTerms)),
    src: srcById.get(p.sourceId),
  }));

  return objectives.map((obj) => {
    const oTerms = expandedObjectiveTerms(obj.text, obj.questions);
    const oSpecTerms = new Set([...oTerms].filter((t) => !GENERIC_DOMAIN_WORDS.has(t) && !entityTerms.has(t)));
    const objLow = obj.text.toLowerCase();
    const isHistoryOrFounders = /\b(founder|founders|co-founder|founding|history|origin|acquisition|ownership)\b/.test(objLow);
    const isVisual = /\b(visual|brand guide|guidelines|logo|typography|color|mascot|design)\b/.test(objLow);
    const isVoice = /\b(voice|tone|messaging|tagline|narrative|editorial)\b/.test(objLow);
    const isReviews = /\b(customer|perception|reputation|review|sentiment|feedback)\b/.test(objLow);
    const isPricing = /\b(pricing|plans|tiers|billing|monetization|business model|revenue)\b/.test(objLow);

    const minHits = obj.source === "user_added" ? 1 : oSpecTerms.size >= 4 ? 2 : 1;

    const matched = passageItems
      .map((item) => {
        // Prevent cross-topic padding (e.g. a pure color-swatch page should NOT pad Founders or Pricing; pricing shouldn't pad Founders)
        const docPurpose = item.src?.documentPurpose;
        const pLow = item.p.text.toLowerCase();
        if (isHistoryOrFounders && docPurpose === "brand_guidelines" && !/\b(founded|founder|200\d|201\d|acquired|history)\b/.test(pLow)) {
          return { ...item, hits: 0 };
        }
        if (isVoice && /\b(hex|rgb|cmyk|pantone|#\w{6})\b/i.test(pLow) && !/\b(voice|tone|tagline|headline|messaging|editorial|nerdy|empathetic)\b/i.test(pLow)) {
          return { ...item, hits: 0 };
        }

        let hits = 0;
        for (const tk of item.specTks) if (oSpecTerms.has(tk)) hits++;

        // Purpose-aware relevance boost ONLY when the passage already shares at least 1 specific objective term
        let bonus = 0;
        if (hits >= 1) {
          if (isReviews && item.src?.ownership === "CUSTOMER_REVIEW") bonus += 2.5;
          if (isVisual && docPurpose === "brand_guidelines") bonus += 2.5;
          if (isHistoryOrFounders && /\b(founded|founder|co-founder|acquired|acquisition|series\s+[ab])\b/i.test(pLow)) bonus += 2;
          if (isPricing && (CUR.test(item.p.text) || /\b(freemium|tier|subscription|annual|monthly|arr|revenue)\b/i.test(pLow))) bonus += 2;
          if (item.src?.authorityTier === "primary" || item.src?.authorityTier === "high") bonus += 0.8;
          else if (item.src?.authorityTier === "low") bonus -= 0.5;
        }
        return { ...item, hits: hits + bonus };
      })
      .filter((x) => x.hits >= minHits)
      .sort((a, b) => b.hits - a.hits || b.p.score - a.p.score)
      .slice(0, 8);

    const sourceIds = [...new Set(matched.map((m) => m.p.sourceId))];
    const passageIds = matched.map((m) => m.p.id);

    // Count distinct publisher origins (target official family = 1 origin; each independent domain = 1 origin)
    const originKeys = new Set(
      sourceIds.map((sid) => {
        const s = srcById.get(sid);
        if (!s) return sid;
        if (s.ownership === "TARGET_OFFICIAL" || s.ownership === "OFFICIAL_DOCUMENTATION" || s.ownership === "PARENT_COMPANY_OFFICIAL") {
          return "official_family";
        }
        return s.hostingDomain || s.domain;
      }),
    );
    const independentSourceCount = originKeys.size;

    const extractedDates = [
      ...new Set(
        matched.flatMap((m) => {
          const found = m.p.text.match(DATE_RE) ?? [];
          DATE_RE.lastIndex = 0;
          return found;
        }),
      ),
    ].slice(0, 8);

    const extractedNumbers = [
      ...new Set(
        matched.flatMap((m) => {
          const found = m.p.text.match(NUM_RE) ?? [];
          NUM_RE.lastIndex = 0;
          return found.map((v) => v.trim());
        }),
      ),
    ].slice(0, 8);

    const quotations = matched
      .map((m) => m.p.text)
      .filter((t) => /["“][^"”]{15,180}["”]/.test(t) || t.length <= 220)
      .slice(0, 4);

    const objConflicts = conflicts
      .filter((c) => c.values.some((v) => sourceIds.includes(v.sourceId)))
      .map((c) => `${c.topic}: ${c.values.map((v) => v.value).join(" vs ")}`)
      .slice(0, 4);

    // Question-level answerability evaluation using specific (non-generic, non-entity-name) terms
    const supportedQuestions: string[] = [];
    const partiallySupportedQuestions: string[] = [];
    const unansweredQuestions: string[] = [];
    for (const q of obj.questions) {
      const qSpec = specificTokens(q, entityTerms);
      const qTerms = qSpec.length ? qSpec : tokens(q);
      const bestMatch = matched.reduce((best, m) => {
        const h = qTerms.filter((tk) => m.tks.has(tk)).length;
        return Math.max(best, h);
      }, 0);
      const hasFullPageBacking = matched.some(
        (m) => m.src?.completeness !== "search_snippet_only" && qTerms.filter((tk) => m.tks.has(tk)).length >= Math.min(2, qTerms.length),
      );
      if (bestMatch >= Math.min(2, qTerms.length) && (hasFullPageBacking || matched.length >= 2)) {
        supportedQuestions.push(q);
      } else if (bestMatch >= 1) {
        partiallySupportedQuestions.push(q);
      } else {
        unansweredQuestions.push(q);
      }
    }

    const fullOrPartialCount = matched.filter((m) => m.src?.completeness !== "search_snippet_only").length;
    const highOrPrimaryCount = matched.filter(
      (m) => m.src?.authorityTier === "primary" || m.src?.authorityTier === "high",
    ).length;

    const evidenceStrength: EvidenceMatrixEntry["evidenceStrength"] =
      matched.length === 0
        ? "none"
        : supportedQuestions.length >= Math.max(1, Math.ceil(obj.questions.length * 0.5)) &&
            fullOrPartialCount >= 1 &&
            (independentSourceCount >= 2 || highOrPrimaryCount >= 1)
          ? "strong"
          : supportedQuestions.length >= 1 || (matched.length >= 2 && fullOrPartialCount >= 1)
            ? "moderate"
            : "weak";

    let coverage: EvidenceMatrixEntry["coverage"];
    if (objConflicts.length > 0) {
      coverage = "conflicting";
    } else if (matched.length === 0) {
      coverage = "uncovered";
    } else if (evidenceStrength === "strong" || (evidenceStrength === "moderate" && supportedQuestions.length > 0)) {
      coverage = "covered";
    } else {
      coverage = "partially_covered";
    }

    return {
      objectiveId: obj.id,
      objective: obj.text,
      priority: obj.priority,
      questions: obj.questions,
      sectionMapping: obj.sectionMapping,
      sourceIds,
      passageIds,
      extractedDates,
      extractedNumbers,
      quotations,
      conflictingEvidence: objConflicts,
      coverage,
      evidenceStrength,
      independentSourceCount,
      supportedQuestions,
      partiallySupportedQuestions,
      unansweredQuestions,
    };
  });
}

/** Deterministic pre-synthesis assessment of which planned research objectives have supporting evidence. */
export function assessObjectiveCoverage(
  passages: Passage[],
  plan: Plan,
  sources: ResearchSource[] = [],
): {
  coveredCount: number;
  partiallyCoveredCount: number;
  totalCount: number;
  uncoveredTopics: string[];
  uncoveredObjectives: ResearchObjective[];
  coverageRatio: number;
  matrix: EvidenceMatrixEntry[];
} {
  const objectives = activeObjectivesOf(plan);
  const totalCount = objectives.length;
  if (!totalCount) {
    return {
      coveredCount: 0,
      partiallyCoveredCount: 0,
      totalCount: 0,
      uncoveredTopics: [],
      uncoveredObjectives: [],
      coverageRatio: 1,
      matrix: [],
    };
  }
  const matrix = buildEvidenceMatrix(passages, sources, plan);
  const coveredCount = matrix.filter((m) => m.coverage === "covered" || m.coverage === "conflicting").length;
  const partiallyCoveredCount = matrix.filter((m) => m.coverage === "partially_covered").length;
  const uncoveredEntries = matrix.filter((m) => m.coverage === "uncovered" || m.coverage === "partially_covered");
  const byId = new Map(objectives.map((o) => [o.id, o]));
  const uncoveredObjectives = uncoveredEntries
    .map((m) => byId.get(m.objectiveId))
    .filter((o): o is ResearchObjective => !!o)
    // Prioritize user-added and high-priority uncovered objectives first!
    .sort((a, b) => {
      const aScore = (a.source === "user_added" ? 4 : 0) + (a.priority === "high" ? 2 : a.priority === "medium" ? 1 : 0);
      const bScore = (b.source === "user_added" ? 4 : 0) + (b.priority === "high" ? 2 : b.priority === "medium" ? 1 : 0);
      return bScore - aScore;
    });

  return {
    coveredCount,
    partiallyCoveredCount,
    totalCount,
    uncoveredTopics: uncoveredObjectives.map((o) => o.text),
    uncoveredObjectives,
    coverageRatio: (coveredCount + partiallyCoveredCount * 0.45) / totalCount,
    matrix,
  };
}
