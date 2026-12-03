import type { Conflict, EvidenceStatus } from "../schema.ts";
import { isOfficial } from "./evidence.ts";
import type { ResearchSource } from "./source.ts";

const CURR = "(?:US\\$|\\$|€|£|₹|USD\\s?|EUR\\s?|GBP\\s?|INR\\s?)";
const AMT = new RegExp(`${CURR}\\s?\\d[\\d,]*(?:\\.\\d+)?`, "gi");
const PLAN = /\b(free|starter|basic|plus|pro|professional|team|teams|business|enterprise|premium|standard|growth|scale|individual)\b/i;
const MULT: Record<string, number> = { k: 1e3, million: 1e6, m: 1e6, billion: 1e9, b: 1e9 };

type Hit = { key: string; topic: string; value: string; sourceId: string; excerpt: string; date?: string; accessDate: string };

function scan(sources: ResearchSource[]): Record<string, Hit[]> {
  const kinds: Record<string, Hit[]> = { pricing: [], date: [], statistic: [] };
  for (const s of sources) {
    if (s.completeness === "search_snippet_only" && !s.text) continue;
    const base = { sourceId: s.id, date: s.publishedDate, accessDate: s.accessDate };
    for (const raw of s.text.split("\n")) {
      const line = raw.replace(/^[-#\s]+/, "").slice(0, 300);
      const plan = line.match(PLAN)?.[1]?.toLowerCase();
      if (plan) for (const m of line.matchAll(AMT)) {
        const per = /(?:\/|per\s)\s?(month|mo\b|year|yr\b|annum|seat|user)/i.exec(line)?.[1]?.toLowerCase().replace(/^mo$/, "month").replace(/^yr$/, "year") ?? "unspecified";
        kinds.pricing.push({ ...base, key: `${plan}|${per}`, topic: `Price of the ${plan} plan (${per})`, value: m[0].replace(/\s+/g, "").toUpperCase(), excerpt: line });
      }
      const d = line.match(/\b(founded|established|incorporated|launched)\s+(?:in\s+)?(?:[A-Z][a-z]+\s+)?((?:19|20)\d{2})\b/i);
      if (d) { const k = /launched/i.test(d[1]) ? "launched" : "founded"; kinds.date.push({ ...base, key: k, topic: `Year ${k}`, value: d[2], excerpt: line }); }
      const st = line.match(/(\d[\d,.]*)\+?\s?(million|billion|k)?\s+(customers|users|employees|teams|developers|companies)/i);
      if (st) { const n = parseFloat(st[1].replace(/,/g, "")) * (MULT[(st[2] ?? "").toLowerCase()] ?? 1); kinds.statistic.push({ ...base, key: st[3].toLowerCase(), topic: `Number of ${st[3].toLowerCase()}`, value: String(n), excerpt: line }); }
    }
  }
  return kinds;
}

/** Deterministic disagreement detection across *different* sources. Disagreements are preserved, never resolved. */
export function detectConflicts(sources: ResearchSource[]): Conflict[] {
  const out: Conflict[] = [];
  for (const [kind, hits] of Object.entries(scan(sources))) {
    const byKey = new Map<string, Hit[]>();
    for (const h of hits) byKey.set(h.key, [...(byKey.get(h.key) ?? []), h]);
    for (const [, hs] of byKey) {
      const perSource = new Map<string, Hit>(); for (const h of hs) if (!perSource.has(h.sourceId)) perSource.set(h.sourceId, h);
      const list = [...perSource.values()];
      if (list.length < 2 || new Set(list.map((h) => h.value)).size < 2) continue;
      out.push({ id: `x${out.length + 1}`, kind, topic: list[0].topic,
        note: "Sources report different values. They may reflect different dates, regions, billing terms or rounds; none was selected over the others.",
        values: list.slice(0, 5).map((h) => ({ value: kind === "statistic" ? h.excerpt.slice(0, 80) : h.value, sourceId: h.sourceId, date: h.date, accessDate: h.accessDate, excerpt: h.excerpt })) });
    }
  }
  return out.slice(0, 8);
}

const words = (s: string) => new Set(s.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []);
const jaccard = (a: Set<string>, b: Set<string>) => { let i = 0; for (const x of a) if (b.has(x)) i++; return i / (a.size + b.size - i || 1); };
const reg = (d: string) => d.split(".").slice(-2).join(".");

/** Count independent origins: all official pages = one origin; same registrable domain = one; near-identical excerpts = one (syndication). */
export function independentOrigins(items: { source: ResearchSource; excerpt: string }[], officialDomains: string[]): number {
  const groups: { key: string; w: Set<string> }[] = [];
  for (const { source, excerpt } of items) {
    const key = isOfficial(source, officialDomains) ? "official" : reg(source.domain); const w = words(excerpt);
    if (groups.some((g) => g.key === key || jaccard(g.w, w) >= 0.7)) continue;
    groups.push({ key, w });
  }
  return groups.length;
}

export function statusFor(a: { kind: "fact" | "inference"; evidence: { source: ResearchSource; excerpt: string }[]; conflict: boolean; officialDomains: string[] }): { status: EvidenceStatus; limitations: string[] } {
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
