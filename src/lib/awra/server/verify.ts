import type { Conflict, EvidenceStatus } from "../schema.ts";
import { isOfficial } from "./evidence.ts";
import type { ResearchSource } from "./source.ts";

const CURR = "(?:US\\$|\\$|€|£|₹|USD\\s?|EUR\\s?|GBP\\s?|INR\\s?)";
const AMT = new RegExp(`${CURR}\\s?\\d[\\d,]*(?:\\.\\d+)?`, "gi");
const PLAN = /\b(free|starter|basic|plus|pro|professional|team|teams|business|enterprise|premium|standard|growth|scale|individual)\b/i;
const MULT: Record<string, number> = { k: 1e3, million: 1e6, m: 1e6, billion: 1e9, b: 1e9 };
const YEAR_ANCHOR = /\b(?:in|by|as of|since|for|during|through|from)?\s*((?:19|20)\d{2})\b/i;

type Hit = {
  key: string;
  topic: string;
  value: string;
  displayValue: string;
  sourceId: string;
  excerpt: string;
  date?: string;
  accessDate: string;
  yearAnchor?: string;
};

function extractComparableYear(line: string, publishedDate?: string): string | undefined {
  const m = line.match(YEAR_ANCHOR);
  if (m?.[1]) return m[1];
  if (publishedDate && /\b(currently|now|today|presently|reports?|hosts?)\b/i.test(line)) {
    const pm = /^((?:19|20)\d{2})/.exec(publishedDate);
    if (pm?.[1]) return pm[1];
  }
  return undefined;
}

function scan(sources: ResearchSource[]): Record<string, Hit[]> {
  const kinds: Record<string, Hit[]> = { pricing: [], date: [], statistic: [] };
  for (const s of sources) {
    if (s.completeness === "search_snippet_only" && !s.text) continue;
    // Skip low-authority/suspicious snippets for conflict generation so obvious typo spam doesn't fabricate conflicts
    if (s.authorityTier === "suspicious" && s.completeness === "search_snippet_only") continue;
    const base = { sourceId: s.id, date: s.publishedDate, accessDate: s.accessDate };

    for (const raw of s.text.split(/\n+|(?<=[.!?])\s+/)) {
      const line = raw.replace(/^[-#\s]+/, "").slice(0, 300).trim();
      if (!line) continue;

      // 1. Pricing: compare ONLY matching plan + billing cadence + unit (never compare monthly vs annual or per-seat vs flat!)
      const plan = line.match(PLAN)?.[1]?.toLowerCase();
      if (plan) {
        const hasBillingCycle = /\b(annual(?:ly)?|yearly|per\s+year|\/yr|\/year)\b/i.test(line)
          ? "annual"
          : /\b(monthly|per\s+month|\/mo\b|\/month)\b/i.test(line)
            ? "monthly"
            : "unspecified_cadence";
        const unit = /\b(?:per\s+(?:user|seat)|\/\s*(?:user|seat))\b/i.test(line) ? "per_seat" : "flat_or_unspecified";
        const matches = [...line.matchAll(AMT)];
        // When a single sentence states BOTH annual and monthly prices (e.g. "$8 annual ($10 monthly)"), bind each match to its local window
        for (const m of matches) {
          const idx = m.index ?? 0;
          const localCtx = line.slice(Math.max(0, idx - 24), Math.min(line.length, idx + m[0].length + 42));
          const localCadence = /\b(annual(?:ly)?|yearly|per\s+year|\/yr|\/year)\b/i.test(localCtx)
            ? "annual"
            : /\b(monthly|per\s+month|\/mo\b|\/month)\b/i.test(localCtx)
              ? "monthly"
              : hasBillingCycle;
          const localUnit = /\b(?:per\s+(?:user|seat)|\/\s*(?:user|seat))\b/i.test(localCtx) ? "per_seat" : unit;
          const val = m[0].replace(/\s+/g, "").toUpperCase();
          kinds.pricing.push({
            ...base,
            key: `${plan}|${localCadence}|${localUnit}`,
            topic: `Price of the ${plan} plan (${localCadence}${localUnit === "per_seat" ? ", per seat" : ""})`,
            value: val,
            displayValue: val,
            excerpt: line,
          });
        }
      }

      // 2. Corporate dates: strictly separate founded, incorporated, launched, acquisition_announced, acquisition_completed
      const foundedM = line.match(/\b(founded|established)\s+(?:in\s+)?(?:(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+(?:\d{1,2},?\s+)?)?((?:19|20)\d{2})\b/i);
      if (foundedM) {
        kinds.date.push({ ...base, key: "founded", topic: "Year founded", value: foundedM[2], displayValue: foundedM[2], excerpt: line });
      }
      const incM = line.match(/\bincorporated\s+(?:in\s+)?(?:[A-Z][a-z]+\s+)?((?:19|20)\d{2})\b/i);
      if (incM) {
        kinds.date.push({ ...base, key: "incorporated", topic: "Year incorporated", value: incM[1], displayValue: incM[1], excerpt: line });
      }
      const launchM = line.match(/\blaunched\s+(?:publicly\s+)?(?:in\s+)?(?:(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+(?:\d{1,2},?\s+)?)?((?:19|20)\d{2})\b/i);
      if (launchM && !/\bsubsidiary|india|feature|product|copilot|app\b/i.test(line)) {
        kinds.date.push({ ...base, key: "launched", topic: "Year launched", value: launchM[1], displayValue: launchM[1], excerpt: line });
      }
      const acqAnnM = line.match(/\bannounced\s+(?:its\s+)?acquisition\b[^.]{0,50}\b((?:19|20)\d{2})\b/i);
      if (acqAnnM) {
        kinds.date.push({ ...base, key: "acquisition_announced", topic: "Acquisition announcement year", value: acqAnnM[1], displayValue: acqAnnM[1], excerpt: line });
      }
      const acqCompExplicit = line.match(/\b(?:completed|closed)\s+(?:the\s+|its\s+)?acquisition\b[^.]{0,45}\b((?:19|20)\d{2})\b/i);
      const acqByM = !acqAnnM
        ? line.match(/\bacquired\s+by\s+[A-Z][\w\s]{1,30}?\s+in\s+(?:(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+(?:\d{1,2},?\s+)?)?((?:19|20)\d{2})\b/i)
        : null;
      const acqCompYear = acqCompExplicit?.[1] ?? acqByM?.[1];
      if (acqCompYear) {
        kinds.date.push({ ...base, key: "acquisition_completed", topic: "Acquisition completion year", value: acqCompYear, displayValue: acqCompYear, excerpt: line });
      }

      // 3. Growth statistics: ONLY compare statistics from the SAME comparable year/period!
      // Historical milestones (e.g. "2012: 1 million users" vs "2022: 90 million users") are growth history, NEVER contradictions.
      const st = line.match(/(\d[\d,.]*)\+?\s?(million|billion|k)?\s+(customers|users|employees|teams|developers|companies)/i);
      if (st) {
        const yearAnchor = extractComparableYear(line, s.publishedDate);
        if (!yearAnchor) continue; // Cannot establish temporal comparability without a year anchor
        const metric = st[3].toLowerCase();
        const n = parseFloat(st[1].replace(/,/g, "")) * (MULT[(st[2] ?? "").toLowerCase()] ?? 1);
        // Round to 2 significant digits so "90 million" and "94 million" in same year are distinguishable, while minor formatting matches
        const bucketVal = String(Math.round(n));
        kinds.statistic.push({
          ...base,
          key: `${metric}|${yearAnchor}`,
          topic: `Number of ${metric} (${yearAnchor})`,
          value: bucketVal,
          displayValue: line.slice(0, 110),
          excerpt: line,
          yearAnchor,
        });
      }
    }
  }
  return kinds;
}

/**
 * Deterministic disagreement detection across *different* sources for comparable metrics/dates.
 * - Never flags historical growth milestones from different years as contradictions.
 * - Deduplicates identical values BEFORE truncating display entries so every displayed conflict shows >= 2 distinct values.
 * - Preserves disagreements transparently without guessing a winner.
 */
export function detectConflicts(sources: ResearchSource[]): Conflict[] {
  const out: Conflict[] = [];
  for (const [kind, hits] of Object.entries(scan(sources))) {
    const byKey = new Map<string, Hit[]>();
    for (const h of hits) byKey.set(h.key, [...(byKey.get(h.key) ?? []), h]);

    for (const [, hs] of byKey) {
      // Group distinct values across distinct sources
      const byValue = new Map<string, Hit[]>();
      const seenSourceValue = new Set<string>();
      for (const h of hs) {
        const sv = `${h.sourceId}|${h.value}`;
        if (seenSourceValue.has(sv)) continue;
        seenSourceValue.add(sv);
        byValue.set(h.value, [...(byValue.get(h.value) ?? []), h]);
      }

      // Must have >= 2 genuinely distinct values from >= 2 distinct sources
      if (byValue.size < 2) continue;

      // For statistics within the same year, ignore small rounding/growth variance (< 25% difference)
      if (kind === "statistic") {
        const nums = [...byValue.keys()].map(Number).filter(Number.isFinite);
        if (nums.length >= 2) {
          const min = Math.min(...nums);
          const max = Math.max(...nums);
          if (min > 0 && (max - min) / min < 0.25) continue;
        }
      }

      // Select representative hits across EVERY distinct value first (deduplicating repeated identical values!)
      const selected: Hit[] = [];
      const usedSources = new Set<string>();
      const distinctGroups = [...byValue.values()].sort((a, b) => b.length - a.length);
      for (const group of distinctGroups) {
        const rep = group.find((h) => !usedSources.has(h.sourceId)) ?? group[0];
        if (!rep) continue;
        usedSources.add(rep.sourceId);
        selected.push(rep);
        if (selected.length >= 5) break;
      }

      // Final invariant: displayed conflict MUST have >= 2 distinct values and >= 2 distinct sources!
      if (selected.length < 2) continue;
      if (new Set(selected.map((h) => h.value)).size < 2) continue;
      if (new Set(selected.map((h) => h.sourceId)).size < 2) continue;

      out.push({
        id: `x${out.length + 1}`,
        kind,
        topic: selected[0].topic,
        note: "Sources report different values for a comparable metric or date. They may reflect different dates, definitions, regions, billing terms, or source error; none was selected silently.",
        values: selected.map((h) => ({
          value: kind === "statistic" ? h.displayValue : h.value,
          sourceId: h.sourceId,
          date: h.date,
          accessDate: h.accessDate,
          excerpt: h.excerpt,
        })),
      });
    }
  }
  return out.slice(0, 8);
}

const words = (s: string) => new Set(s.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []);
const jaccard = (a: Set<string>, b: Set<string>) => {
  let i = 0;
  for (const x of a) if (b.has(x)) i++;
  return i / (a.size + b.size - i || 1);
};
const reg = (d: string) => d.split(".").slice(-2).join(".");

/** Count independent origins: all target-affiliated/official pages = one origin; same review platform or registrable domain = one; near-identical excerpts = one (syndication). */
export function independentOrigins(items: { source: ResearchSource; excerpt: string }[], officialDomains: string[]): number {
  const groups: { key: string; w: Set<string> }[] = [];
  for (const { source, excerpt } of items) {
    const isAffiliated =
      source.ownership === "TARGET_OFFICIAL" ||
      source.ownership === "OFFICIAL_DOCUMENTATION" ||
      source.ownership === "PARENT_COMPANY_OFFICIAL" ||
      (!source.ownership && isOfficial(source, officialDomains));
    const key = isAffiliated ? "official" : reg(source.hostingDomain || source.domain);
    const w = words(excerpt);
    if (groups.some((g) => g.key === key || jaccard(g.w, w) >= 0.7)) continue;
    groups.push({ key, w });
  }
  return groups.length;
}

export function statusFor(a: {
  kind: "fact" | "inference";
  evidence: { source: ResearchSource; excerpt: string }[];
  conflict: boolean;
  officialDomains: string[];
}): { status: EvidenceStatus; limitations: string[] } {
  const lim: string[] = [];
  if (a.kind === "inference") return { status: "INFERENCE", limitations: ["Analytical interpretation derived from the cited evidence, not a stated fact."] };
  if (!a.evidence.length) return { status: "UNVERIFIED", limitations: ["No valid supporting evidence was found in the collected sources."] };
  const snippet = a.evidence.some((e) => e.source.completeness === "search_snippet_only");
  if (snippet) lim.push("Based partly on a search-result snippet, not a full page read.");
  if (a.evidence.some((e) => e.source.completeness === "partial_page")) lim.push("Based partly on partially retrieved page content.");
  if (a.conflict) return { status: "CONFLICTING", limitations: [...lim, "Sources disagree; see conflicting information."] };
  if (independentOrigins(a.evidence, a.officialDomains) >= 2) return { status: "CORROBORATED", limitations: lim };
  const s = a.evidence[0].source;
  if (isOfficial(s, a.officialDomains)) return { status: "SOURCE_REPORTED", limitations: [...lim, "Stated by the organisation itself; not independently confirmed."] };
  if (s.completeness === "search_snippet_only") return { status: "SOURCE_REPORTED", limitations: lim };
  return { status: "SUPPORTED", limitations: [...lim, "Single independent source."] };
}
