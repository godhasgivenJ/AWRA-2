import { modeDef } from "../modes.ts";
import type { Plan, TargetEntity } from "../schema.ts";
import type { ResearchSource } from "./source.ts";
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
  "the and for with that this from your have will are what which about into their there them they been more than also such only other some very when where while".split(" "),
);
const tokens = (s: string) => (s.toLowerCase().match(/[a-z0-9$€£%]{4,}/g) ?? []).filter((t) => !STOP.has(t));
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const CUR = /(?:US\$|\$|€|£|₹|\b(?:USD|EUR|GBP|INR)\s?)\d/;

const BOILERPLATE_NOISE =
  /\b(?:we use cookies|by clicking accept|cookie preferences|privacy preference center|skip to main content|all rights reserved|terms of use and privacy policy|subscribe to our newsletter|sign up for free today)\b/i;

export const isOfficial = (s: ResearchSource, domains: string[]) =>
  domains.some((d) => s.domain === d || s.domain.endsWith("." + d));

export function statementClass(s: ResearchSource, domains: string[]): StatementClass {
  if (s.completeness === "search_snippet_only") return "search_snippet";
  if (isOfficial(s, domains)) return "official";
  return s.type === "community_discussion" ? "community" : "independent";
}

/**
 * Deterministic: normalize, filter navigation/cookie noise, dedupe, diversify across sources & objectives,
 * and bound total size so a single verbose subpage never dominates the entire analysis.
 */
export function buildEvidence(
  sources: ResearchSource[],
  plan: Plan,
  question: string,
  maxChars: number,
  maxPerSource: number,
): Passage[] {
  const topicTermSets = plan.topics.map((t) => new Set(tokens(t)));
  const globalTerms = new Set(tokens([...plan.topics, question, plan.objective, ...modeDef(plan.mode).objectives].join(" ")));
  const seen = new Set<string>();
  const all: (Passage & { order: number; topicHits: number[] })[] = [];
  let order = 0;

  for (const s of sources) {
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
      // Drop nav-like pipe/link menus with minimal prose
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
      const topicHits: number[] = [];
      for (let ti = 0; ti < topicTermSets.length; ti++) {
        if (tk.some((t) => topicTermSets[ti].has(t))) topicHits.push(ti);
      }

      const kind = table
        ? "table"
        : CUR.test(line)
          ? "price"
          : /\b\d[\d,.]*\s?(%|k|m|million|billion|users|customers|employees|ms|gb|tb|credits?|tokens?|requests?)\b/i.test(line)
            ? "figure"
            : /\b(19|20)\d{2}\b/.test(line)
              ? "date"
              : "text";

      const kindBonus = kind === "price" ? 4 : kind === "table" ? 3 : kind === "figure" ? 3 : kind === "date" ? 1.5 : 0;
      const recencyBonus = s.publishedDate && Date.now() - Date.parse(s.publishedDate) < 365 * 864e5 ? 1 : 0;
      const indepBonus = s.origin === "web_search" && s.completeness !== "search_snippet_only" ? 1.5 : 0;
      const score = Math.min(hit, 7) * 1.8 + kindBonus + recencyBonus + indepBonus;
      all.push({ id: "", sourceId: s.id, text, kind, score, order: order++, topicHits });
    }
  }

  const picked = new Set<number>();
  let chars = 0;
  const perCount = new Map<string, number>();
  const perChars = new Map<string, number>();
  const topicCovered = new Array<number>(plan.topics.length).fill(0);
  // Prevent any single verbose page from consuming >30% of total evidence budget when 4+ sources exist
  const maxCharsPerSource = sources.length >= 4 ? Math.max(1_800, Math.floor(maxChars * 0.28)) : maxChars;

  const ranked = [...all].sort((a, b) => b.score - a.score || a.order - b.order);
  const take = (p: (typeof all)[number]) => {
    picked.add(p.order);
    chars += p.text.length;
    perCount.set(p.sourceId, (perCount.get(p.sourceId) ?? 0) + 1);
    perChars.set(p.sourceId, (perChars.get(p.sourceId) ?? 0) + p.text.length);
    for (const ti of p.topicHits) topicCovered[ti]++;
  };

  // Pass 1: Represent every collected source with its strongest relevant passage
  for (const s of sources) {
    const best = ranked.find((p) => p.sourceId === s.id);
    if (best && chars + best.text.length <= maxChars) take(best);
  }

  // Pass 2: Cover uncovered research objectives first (diversifying across topics & sources)
  for (let ti = 0; ti < plan.topics.length; ti++) {
    if (topicCovered[ti] > 0) continue;
    const match = ranked.find(
      (p) =>
        !picked.has(p.order) &&
        p.topicHits.includes(ti) &&
        (perCount.get(p.sourceId) ?? 0) < maxPerSource &&
        (perChars.get(p.sourceId) ?? 0) + p.text.length <= maxCharsPerSource &&
        chars + p.text.length <= maxChars,
    );
    if (match) take(match);
  }

  // Pass 3: Fill remaining evidence budget with highest-density passages under per-source diversity caps
  for (const p of ranked) {
    if (picked.has(p.order)) continue;
    if ((perCount.get(p.sourceId) ?? 0) >= maxPerSource) continue;
    if ((perChars.get(p.sourceId) ?? 0) + p.text.length > maxCharsPerSource) continue;
    if (chars + p.text.length > maxChars) continue;
    if (p.score <= 0 && picked.size >= 8) continue;
    take(p);
  }

  return all
    .filter((p) => picked.has(p.order))
    .sort((a, b) => a.order - b.order)
    .map((p, i) => ({ id: `e${i + 1}`, sourceId: p.sourceId, text: p.text, kind: p.kind, score: Math.round(p.score * 10) / 10 }));
}

/**
 * Deterministic source-level relevance filter applied before AI synthesis.
 * Keeps all user-provided pages and drops off-topic/platform-only pages so irrelevant sources
 * are neither counted as meaningful coverage nor sent to the AI provider.
 */
export function filterRelevantSources(
  sources: ResearchSource[],
  targetEntities: TargetEntity[],
): { relevant: ResearchSource[]; rejected: ResearchSource[] } {
  if (!targetEntities.length) return { relevant: sources, rejected: [] };
  const domains = targetEntities.filter((e) => !e.isPlatformHosted).map((e) => e.domain);
  const terms = [...new Set(targetEntities.flatMap((e) => e.terms))];
  const relevant: ResearchSource[] = [];
  const rejected: ResearchSource[] = [];
  const seenHashes = new Set<string>();

  for (const s of sources) {
    const hashKey = s.contentHash ?? `${s.canonicalUrl}|${s.text.slice(0, 120)}`;
    if (seenHashes.has(hashKey) && s.origin !== "user_provided") {
      rejected.push(s);
      continue;
    }
    if (s.origin === "user_provided") {
      seenHashes.add(hashKey);
      relevant.push(s);
      continue;
    }
    const score = scoreSearchResultRelevance(
      { title: s.title, url: s.url, domain: s.domain, snippet: s.text.slice(0, 700) },
      domains,
      terms,
      targetEntities,
    );
    if (score <= 0) {
      rejected.push(s);
      continue;
    }
    seenHashes.add(hashKey);
    relevant.push(s);
  }
  return { relevant, rejected };
}

/** Deterministic pre-synthesis assessment of which planned research objectives have supporting evidence. */
export function assessObjectiveCoverage(
  passages: Passage[],
  plan: Plan,
): { coveredCount: number; totalCount: number; uncoveredTopics: string[]; coverageRatio: number } {
  const totalCount = plan.topics.length;
  if (!totalCount) return { coveredCount: 0, totalCount: 0, uncoveredTopics: [], coverageRatio: 1 };
  const passageTokenSets = passages.map((p) => new Set(tokens(p.text)));
  let coveredCount = 0;
  const uncoveredTopics: string[] = [];
  for (const topic of plan.topics) {
    const tks = tokens(topic);
    if (!tks.length) {
      coveredCount++;
      continue;
    }
    const minHits = tks.length >= 3 ? 2 : 1;
    const hasSupport = passageTokenSets.some((set) => tks.filter((tk) => set.has(tk)).length >= minHits);
    if (hasSupport) coveredCount++;
    else uncoveredTopics.push(topic);
  }
  return {
    coveredCount,
    totalCount,
    uncoveredTopics,
    coverageRatio: coveredCount / totalCount,
  };
}
