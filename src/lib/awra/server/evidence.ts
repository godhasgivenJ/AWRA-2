import { modeDef } from "../modes.ts";
import type { Plan } from "../schema.ts";
import type { ResearchSource } from "./source.ts";

export type Passage = { id: string; sourceId: string; text: string; kind: "table" | "price" | "figure" | "date" | "text"; score: number };
export type StatementClass = "official" | "independent" | "community" | "search_snippet";

const STOP = new Set("the and for with that this from your have will are what which about into their there them they been more than also such only other some very when where while".split(" "));
const tokens = (s: string) => (s.toLowerCase().match(/[a-z0-9$€£%]{4,}/g) ?? []).filter((t) => !STOP.has(t));
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const CUR = /(?:US\$|\$|€|£|₹|\b(?:USD|EUR|GBP|INR)\s?)\d/;

export const isOfficial = (s: ResearchSource, domains: string[]) => domains.some((d) => s.domain === d || s.domain.endsWith("." + d));
export function statementClass(s: ResearchSource, domains: string[]): StatementClass {
  if (s.completeness === "search_snippet_only") return "search_snippet";
  if (isOfficial(s, domains)) return "official";
  return s.type === "community_discussion" ? "community" : "independent";
}

/** Deterministic: normalize, dedupe, rank by objective relevance, bound size. Preserves provenance and verbatim text. */
export function buildEvidence(sources: ResearchSource[], plan: Plan, question: string, maxChars: number, maxPerSource: number): Passage[] {
  const terms = new Set(tokens([...plan.topics, question, plan.objective, ...modeDef(plan.mode).objectives].join(" ")));
  const seen = new Set<string>(); const all: (Passage & { order: number })[] = []; let order = 0;
  for (const s of sources) {
    let heading = "";
    for (const raw of s.text.split("\n")) {
      let line = raw.trim(); if (!line) continue;
      if (line.startsWith("#")) { heading = line.replace(/^#+\s*/, ""); continue; }
      const table = line.startsWith("[table]"); line = line.replace(/^- /, "").replace(/^\[table\]\s*/, "").slice(0, 500);
      if (line.length < 20) continue;
      const key = norm(line); if (seen.has(key)) continue; seen.add(key);
      const text = heading && !table && !line.toLowerCase().startsWith(heading.toLowerCase()) ? `${heading}: ${line}` : line;
      const tk = tokens(text); const hit = tk.filter((t) => terms.has(t)).length;
      const kind = table ? "table" : CUR.test(line) ? "price" : /\b\d[\d,.]*\s?(%|k|m|million|billion|users|customers|employees)\b/i.test(line) ? "figure" : /\b(19|20)\d{2}\b/.test(line) ? "date" : "text";
      const score = hit * 2 + (kind === "price" ? 3 : kind === "figure" ? 2 : kind === "date" || kind === "table" ? 1 : 0) + (s.publishedDate && Date.now() - Date.parse(s.publishedDate) < 365 * 864e5 ? 1 : 0);
      all.push({ id: "", sourceId: s.id, text, kind, score, order: order++ });
    }
  }
  const picked = new Set<number>(); let chars = 0; const per = new Map<string, number>();
  const ranked = [...all].sort((a, b) => b.score - a.score || a.order - b.order);
  const take = (p: (typeof all)[number]) => { picked.add(p.order); chars += p.text.length; per.set(p.sourceId, (per.get(p.sourceId) ?? 0) + 1); };
  for (const s of sources) { const f = ranked.find((p) => p.sourceId === s.id); if (f && chars + f.text.length <= maxChars) take(f); } // every source represented
  for (const p of ranked) {
    if (picked.has(p.order) || (per.get(p.sourceId) ?? 0) >= maxPerSource) continue;
    if (chars + p.text.length > maxChars) continue;
    if (p.score <= 0 && picked.size >= 6) continue; // skip irrelevant filler
    take(p);
  }
  return all.filter((p) => picked.has(p.order)).sort((a, b) => a.order - b.order).map((p, i) => ({ id: `e${i + 1}`, sourceId: p.sourceId, text: p.text, kind: p.kind, score: p.score }));
}
