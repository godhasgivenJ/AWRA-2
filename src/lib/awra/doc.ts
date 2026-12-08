// Client-safe pure document model: one canonical Report + edit operations, history, filtering, retrieval, markdown.
import type { Block, Claim, EvidenceStatus, Report, SourceOut } from "./schema";

export type TemplateId = "minimal" | "professional" | "academic" | "corporate" | "technology" | "editorial";
export type ReportAppearanceFlags = {
  includeMissingInformation: boolean;
  includeConflictingInformation: boolean;
  includeResearchLimitations: boolean;
  includeMethodology: boolean;
  includeAiDiagnostics: boolean;
};
export type DocStyle = {
  template: TemplateId;
  accent: string;
  font: "sans" | "serif" | "mono";
  size: "sm" | "md" | "lg";
  showSummary: boolean;
  showToc: boolean;
  showSources: boolean;
  citation: "list" | "key" | "full";
  showMissing?: boolean;
  showConflicts?: boolean;
  showLimitations?: boolean;
  showMethodology?: boolean;
  showDiagnostics?: boolean;
};
export const TEMPLATES: Record<TemplateId, { label: string; font: DocStyle["font"]; accent: string; headings: "normal" | "caps" | "rule" }> = {
  minimal: { label: "Minimal", font: "sans", accent: "#444444", headings: "normal" },
  professional: { label: "Professional", font: "sans", accent: "#1d4ed8", headings: "rule" },
  academic: { label: "Academic", font: "serif", accent: "#7f1d1d", headings: "normal" },
  corporate: { label: "Corporate", font: "sans", accent: "#0f766e", headings: "caps" },
  technology: { label: "Technology", font: "mono", accent: "#d96a32", headings: "rule" },
  editorial: { label: "Editorial", font: "serif", accent: "#111111", headings: "caps" },
};
export const defaultStyle = (citation: DocStyle["citation"], appearance?: Partial<ReportAppearanceFlags>): DocStyle => ({
  template: "professional",
  accent: TEMPLATES.professional.accent,
  font: "sans",
  size: "md",
  showSummary: true,
  showToc: true,
  showSources: true,
  citation,
  showMissing: appearance?.includeMissingInformation ?? false,
  showConflicts: appearance?.includeConflictingInformation ?? false,
  showLimitations: appearance?.includeResearchLimitations ?? false,
  showMethodology: appearance?.includeMethodology ?? false,
  showDiagnostics: appearance?.includeAiDiagnostics ?? false,
});
export function resolveReportAppearance(
  style?: Partial<DocStyle>,
  fallback?: Partial<ReportAppearanceFlags>,
): ReportAppearanceFlags {
  return {
    includeMissingInformation: style?.showMissing ?? fallback?.includeMissingInformation ?? false,
    includeConflictingInformation: style?.showConflicts ?? fallback?.includeConflictingInformation ?? false,
    includeResearchLimitations: style?.showLimitations ?? fallback?.includeResearchLimitations ?? false,
    includeMethodology: style?.showMethodology ?? fallback?.includeMethodology ?? false,
    includeAiDiagnostics: style?.showDiagnostics ?? fallback?.includeAiDiagnostics ?? false,
  };
}
export function styleWithAppearance(style: DocStyle, patch: Partial<ReportAppearanceFlags>): DocStyle {
  return {
    ...style,
    ...(patch.includeMissingInformation !== undefined ? { showMissing: patch.includeMissingInformation } : {}),
    ...(patch.includeConflictingInformation !== undefined ? { showConflicts: patch.includeConflictingInformation } : {}),
    ...(patch.includeResearchLimitations !== undefined ? { showLimitations: patch.includeResearchLimitations } : {}),
    ...(patch.includeMethodology !== undefined ? { showMethodology: patch.includeMethodology } : {}),
    ...(patch.includeAiDiagnostics !== undefined ? { showDiagnostics: patch.includeAiDiagnostics } : {}),
  };
}
export const FONTS = { sans: "ui-sans-serif, -apple-system, 'Inter', 'Segoe UI', sans-serif", serif: "Georgia, 'Times New Roman', serif", mono: "ui-monospace, 'SF Mono', Menlo, monospace" };

export type DocData = { report: Report; hidden: string[]; excluded: string[] };
export type Hist = { past: DocData[]; present: DocData; future: DocData[]; key?: string };
export const newHist = (report: Report): Hist => ({ past: [], present: { report: recite(report), hidden: [], excluded: [] }, future: [] });
/** Same `key` consecutively (typing in one field) coalesces into one undo step. */
export function commit(h: Hist, next: DocData, key?: string): Hist {
  if (next === h.present) return h;
  const d = { ...next, report: recite(next.report) };
  if (key && key === h.key) return { ...h, present: d, future: [] };
  return { past: [...h.past.slice(-49), h.present], present: d, future: [], key };
}
export const undo = (h: Hist): Hist => (h.past.length ? { past: h.past.slice(0, -1), present: h.past[h.past.length - 1], future: [h.present, ...h.future] } : h);
export const redo = (h: Hist): Hist => (h.future.length ? { past: [...h.past, h.present], present: h.future[0], future: h.future.slice(1) } : h);

// ---- citations derive from claim → source mapping (never stored independently) ----
export function citesOf(r: Report, claimIds: string[]): number[] {
  const n = new Map(r.sources.map((s) => [s.id, s.n])); const c = new Map(r.claims.map((x) => [x.id, x]));
  return [...new Set(claimIds.flatMap((id) => (c.get(id)?.sourceIds ?? []).map((s) => n.get(s)).filter((x): x is number => !!x)))].sort((a, b) => a - b);
}
export function recite(r: Report): Report {
  const f = (ids: string[]) => citesOf(r, ids);
  const blocks = (bs: Block[]): Block[] => bs.map((b): Block => {
    if ("items" in b) return { ...b, items: b.items.map((i) => ({ ...i, cites: f(i.claimIds) })) };
    if ("data" in b) return { ...b, data: b.data.map((d) => ({ ...d, cites: f(d.claimIds) })) };
    if ("claimIds" in b) return { ...b, cites: f(b.claimIds) };
    return b;
  });
  const seenIds = new Set<string>();
  const dedupedSections = r.sections.map((s, idx) => {
    const base = s.id?.trim() || `sec_${idx + 1}`;
    let id = base;
    let suffix = 2;
    while (seenIds.has(id)) id = `${base}_${suffix++}`;
    seenIds.add(id);
    return { ...s, id, blocks: blocks(s.blocks) };
  });
  return { ...r, executiveSummary: { ...r.executiveSummary, cites: f(r.executiveSummary.claimIds) }, keyFindings: r.keyFindings.map((k) => ({ ...k, cites: f(k.claimIds) })),
    sections: dedupedSections };
}

const markEdited = (r: Report, ids: string[]): Report => (ids.length ? { ...r, claims: r.claims.map((c) => (ids.includes(c.id) ? { ...c, userEdited: true } : c)) } : r);
const mapSec = (d: DocData, id: string, fn: (b: Block[]) => Block[]): DocData => ({ ...d, report: { ...d.report, sections: d.report.sections.map((s) => (s.id === id ? { ...s, blocks: fn(s.blocks) } : s)) } });
const claimIdsOf = (b: Block): string[] => ("items" in b ? b.items.flatMap((i) => i.claimIds) : "data" in b ? b.data.flatMap((x) => x.claimIds) : "claimIds" in b ? b.claimIds : []);

export const setTitle = (d: DocData, title: string): DocData => ({ ...d, report: { ...d.report, title } });
export function setSummary(d: DocData, text: string): DocData { const ids = d.report.executiveSummary.claimIds; return { ...d, report: markEdited({ ...d.report, executiveSummary: { ...d.report.executiveSummary, text, edited: text !== d.report.executiveSummary.text ? true : d.report.executiveSummary.edited } as Report["executiveSummary"] }, ids) }; }
export function setFinding(d: DocData, id: string, text: string): DocData { const k = d.report.keyFindings.find((x) => x.id === id); return { ...d, report: markEdited({ ...d.report, keyFindings: d.report.keyFindings.map((x) => (x.id === id ? { ...x, text, edited: true } : x)) }, k?.claimIds ?? []) }; }
/** Replace one block (text edits). Claim IDs and citations are preserved; touched claims are flagged user-edited. */
export function setBlock(d: DocData, secId: string, bi: number, next: Block): DocData {
  const sec = d.report.sections.find((s) => s.id === secId); const old = sec?.blocks[bi]; if (!sec || !old) return d;
  const flagged: Block = "items" in next ? { ...next, items: next.items.map((i, k) => ({ ...i, edited: i.text !== (old as { items: { text: string }[] }).items?.[k]?.text ? true : i.edited })) } : "claimIds" in next && "text" in next && "text" in old && next.text !== old.text ? { ...next, edited: true } : next;
  const nd = mapSec(d, secId, (bs) => bs.map((b, i) => (i === bi ? flagged : b)));
  const changed = JSON.stringify(flagged) !== JSON.stringify(old);
  return changed ? { ...nd, report: markEdited(nd.report, claimIdsOf(old)) } : nd;
}
export const bulletsFromText = (b: Extract<Block, { items: unknown[] }>, text: string): Block => {
  const lines = text.split("\n").map((l) => l.replace(/^\s*(?:[•\-*]|\d+\.)\s*/, "")).filter((l) => l.trim());
  return { ...b, items: lines.map((t, i) => ({ text: t, claimIds: b.items[i]?.claimIds ?? [], cites: b.items[i]?.cites ?? [] })) };
};
let uid = 0;
export function addSection(d: DocData, heading = "New section"): DocData {
  const id = `sec_u${Date.now().toString(36)}${uid++}`;
  return { ...d, report: { ...d.report, sections: [...d.report.sections, { id, heading, blocks: [{ type: "paragraph", text: "", claimIds: [], cites: [] }] }] } };
}
export const removeSection = (d: DocData, id: string): DocData => ({ ...d, report: { ...d.report, sections: d.report.sections.filter((s) => s.id !== id) }, hidden: d.hidden.filter((h) => h !== id) });
export function moveSection(d: DocData, id: string, dir: -1 | 1): DocData {
  const a = [...d.report.sections]; const i = a.findIndex((s) => s.id === id); const j = i + dir; if (i < 0 || j < 0 || j >= a.length) return d;
  [a[i], a[j]] = [a[j], a[i]]; return { ...d, report: { ...d.report, sections: a } };
}
export const renameSection = (d: DocData, id: string, heading: string): DocData => ({ ...d, report: { ...d.report, sections: d.report.sections.map((s) => (s.id === id ? { ...s, heading } : s)) } });
export const toggleHidden = (d: DocData, id: string): DocData => ({ ...d, hidden: d.hidden.includes(id) ? d.hidden.filter((x) => x !== id) : [...d.hidden, id] });
export const toggleExcluded = (d: DocData, id: string): DocData => ({ ...d, excluded: d.excluded.includes(id) ? d.excluded.filter((x) => x !== id) : [...d.excluded, id] });
export const replaceBlocks = (d: DocData, secId: string, blocks: Block[]): DocData => mapSec(d, secId, () => blocks);
export function addBlock(d: DocData, secId: string, type: "paragraph" | "subheading" | "bullets" | "numbered" | "quote"): DocData {
  const b: Block = type === "subheading" ? { type, text: "" } : type === "bullets" || type === "numbered" ? { type, items: [{ text: "", claimIds: [], cites: [] }] } : { type, text: "", claimIds: [], cites: [] };
  return mapSec(d, secId, (bs) => [...bs, b]);
}
export const removeBlock = (d: DocData, secId: string, bi: number): DocData => mapSec(d, secId, (bs) => bs.filter((_, i) => i !== bi));
export function setCell(d: DocData, secId: string, bi: number, r: number, c: number, text: string): DocData {
  const b = d.report.sections.find((s) => s.id === secId)?.blocks[bi]; if (!b || b.type !== "table") return d;
  const rows = b.rows.map((row, ri) => (ri === r ? row.map((x, ci) => (ci === c ? text : x)) : row));
  const touched = b.cellClaims?.[r]?.[c] ?? [];
  const nd = mapSec(d, secId, (bs) => bs.map((x, i) => (i === bi ? { ...b, rows, edited: touched.length ? true : b.edited } : x)));
  return { ...nd, report: markEdited(nd.report, touched) };
}
/** Insert a new section (e.g. from chat); claims stay linked so citations and evidence status carry over. */
export function insertSection(d: DocData, heading: string, blocks: Block[]): DocData {
  const id = `sec_u${Date.now().toString(36)}${uid++}`;
  return { ...d, report: { ...d.report, sections: [...d.report.sections, { id, heading, blocks }] } };
}

// ---- derived flags ----
export type Flag = { excludedAll: boolean; excludedSome: boolean; edited: boolean };
export function flagsFor(r: Report, excluded: string[], claimIds: string[], edited?: boolean): Flag {
  const cs = claimIds.map((id) => r.claims.find((c) => c.id === id)).filter((c): c is Claim => !!c);
  const all = cs.length > 0 && cs.every((c) => c.sourceIds.length > 0 && c.sourceIds.every((s) => excluded.includes(s)));
  const some = !all && cs.some((c) => c.sourceIds.some((s) => excluded.includes(s)));
  return { excludedAll: all, excludedSome: some, edited: !!edited && cs.length > 0 };
}
const PRIORITY: EvidenceStatus[] = ["CONFLICTING", "UNVERIFIED", "INFERENCE", "SOURCE_REPORTED", "SUPPORTED", "CORROBORATED"];
export function worstStatus(r: Report, ids: string[]): EvidenceStatus | null {
  const st = ids.map((id) => r.claims.find((c) => c.id === id)?.status).filter((x): x is EvidenceStatus => !!x);
  return PRIORITY.find((p) => st.includes(p)) ?? null;
}
export const STATUS_LABEL: Record<EvidenceStatus | "USER_EDITED", string> = { SUPPORTED: "Supported", CORROBORATED: "Corroborated", SOURCE_REPORTED: "Source reported", CONFLICTING: "Conflicting", INFERENCE: "Inference", UNVERIFIED: "Unverified", USER_EDITED: "User edited" };
export const STATUS_MARK: Record<EvidenceStatus | "USER_EDITED", string> = { SUPPORTED: "●", CORROBORATED: "●●", SOURCE_REPORTED: "◐", CONFLICTING: "⚠", INFERENCE: "◇", UNVERIFIED: "○", USER_EDITED: "✎" };

/**
 * Returns concise, factual inline caveats for affected claims so material uncertainty
 * (conflicting sources, unverified claims, snippet-only evidence, excluded sources)
 * remains visible directly beside the finding even when optional appendix sections are hidden.
 */
export function inlineCaveatsForClaims(r: Report, claimIds: string[], excluded: string[] = []): string[] {
  if (!claimIds.length) return [];
  const claimMap = new Map(r.claims.map((c) => [c.id, c]));
  const srcMap = new Map(r.sources.map((s) => [s.id, s]));
  const claims = claimIds.map((id) => claimMap.get(id)).filter((c): c is Claim => !!c);
  if (!claims.length) return [];

  const caveats: string[] = [];
  const pushUnique = (msg: string) => {
    const clean = msg.trim();
    if (clean && !caveats.some((x) => x.toLowerCase() === clean.toLowerCase())) caveats.push(clean);
  };

  if (claims.some((c) => c.status === "CONFLICTING")) {
    const claimSrcIds = new Set(claims.filter((c) => c.status === "CONFLICTING").flatMap((c) => c.sourceIds));
    const matchedTopics = r.conflicts
      .filter((cf) => cf.values.some((v) => claimSrcIds.has(v.sourceId)))
      .map((cf) => cf.topic)
      .slice(0, 2);
    pushUnique(matchedTopics.length ? `Conflicting sources on ${matchedTopics.join(", ")}` : "Conflicting sources reported");
  }

  if (claims.some((c) => c.status === "UNVERIFIED")) {
    pushUnique("Unverified");
  }

  const allExcluded = claims.every((c) => c.sourceIds.length > 0 && c.sourceIds.every((sid) => excluded.includes(sid)));
  if (allExcluded) {
    pushUnique("Cited sources excluded — unsupported");
  } else {
    const activeSources = claims
      .flatMap((c) => c.sourceIds)
      .filter((sid) => !excluded.includes(sid))
      .map((sid) => srcMap.get(sid))
      .filter((s): s is SourceOut => !!s);
    if (activeSources.length > 0 && activeSources.every((s) => s.completeness === "search_snippet_only")) {
      pushUnique("Based on search snippet only");
    }
  }

  return caveats;
}

/**
 * Surfaces concise, non-operational material uncertainty notes when dedicated appendix sections
 * are hidden and key caveats would otherwise be omitted completely.
 */
export function materialUncertaintyNotes(r: Report, appearance: ReportAppearanceFlags): string[] {
  const notes: string[] = [];
  if (!appearance.includeResearchLimitations && r.coverageStatus === "limited") {
    notes.push("Limited public evidence was available for this subject; unsupported sections were omitted rather than extrapolated.");
  }
  if (
    !appearance.includeResearchLimitations &&
    r.sources.length > 0 &&
    r.sources.every((s) => s.completeness === "search_snippet_only")
  ) {
    notes.push("All collected sources are search-result snippets only; full webpages could not be retrieved.");
  }
  if (!appearance.includeMissingInformation && r.evidenceMatrix?.length) {
    const uncoveredHigh = r.evidenceMatrix
      .filter((m) => m.priority === "high" && m.coverage === "uncovered")
      .map((m) => m.objective.trim())
      .filter(Boolean)
      .slice(0, 3);
    if (uncoveredHigh.length > 0) {
      notes.push(`Unsupported research objective${uncoveredHigh.length === 1 ? "" : "s"}: ${uncoveredHigh.join("; ")}.`);
    }
  }
  if (!appearance.includeConflictingInformation && r.conflicts.length > 0) {
    const inlineConflictSources = new Set(
      r.claims.filter((c) => c.status === "CONFLICTING").flatMap((c) => c.sourceIds),
    );
    const unattributed = r.conflicts.filter((cf) => !cf.values.some((v) => inlineConflictSources.has(v.sourceId)));
    for (const cf of unattributed.slice(0, 2)) {
      const vals = cf.values.map((v) => v.value).slice(0, 2).join(" vs. ");
      notes.push(`Conflicting sources on ${cf.topic}${vals ? ` (${vals})` : ""}.`);
    }
  }
  return notes;
}

// ---- source filtering ----
export type SourceFilter = "all" | "official" | "independent" | "news" | "reviews" | "community" | "documents" | "snippets";
export function filterSources(src: SourceOut[], f: SourceFilter, q: string): SourceOut[] {
  const t = q.trim().toLowerCase();
  return src.filter((s) => {
    const ok = f === "all" ? true : f === "official" ? s.statementClass === "official" : f === "independent" ? s.statementClass === "independent" : f === "news" ? s.type === "news_article" : f === "reviews" ? s.type === "independent_review" : f === "community" ? s.type === "community_discussion" : f === "documents" ? s.type === "public_pdf" : s.completeness === "search_snippet_only";
    return ok && (!t || s.title.toLowerCase().includes(t) || s.domain.toLowerCase().includes(t));
  });
}
const LOCAL_OR_PRIVATE_HOST = /^(?:localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[?::1\]?|10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[0-1])(?:\.\d{1,3}){2}|169\.254(?:\.\d{1,3}){2}|.*\.localhost|.*\.local|.*\.internal)$/i;

/** Validates external http/https URLs and strictly blocks localhost/loopback/private links from appearing in exports. */
export const safeHref = (u: string): string | undefined => {
  try {
    const x = new URL(u);
    if (x.protocol !== "http:" && x.protocol !== "https:") return undefined;
    if (LOCAL_OR_PRIVATE_HOST.test(x.hostname)) return undefined;
    return x.toString();
  } catch {
    return undefined;
  }
};

/** Scrubs any localhost/loopback URLs from metadata labels before rendering in exported documents. */
export function sanitizeExternalLabel(text: string): string {
  return String(text ?? "")
    .replace(/https?:\/\/(?:localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[::1\])(?::\d+)?[^\s,)]*/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Distinguishes unanalysed evidence-only partial reports from completed or partially analysed reports. */
export function isEvidenceOnlyReport(r: Report): boolean {
  if (r.analysisStatus === "evidence_only") return true;
  if (r.analysisStatus === "complete") return false;
  if (r.status !== "partial") return false;
  return (
    r.sections.length === 0 ||
    r.sections.every((s) => /collected evidence|unanalysed/i.test(s.heading)) ||
    /ai analysis was not completed/i.test(r.executiveSummary.text)
  );
}

/** Formats an ISO/YYYY-MM-DD date string to D-M-YYYY without leading zeros or timezone shifts. */
export function formatReportDate(iso?: string): string {
  if (!iso) return "";
  const trimmed = iso.trim();
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(trimmed);
  if (!m) return trimmed.slice(0, 10);
  const year = m[1];
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (!Number.isFinite(month) || !Number.isFinite(day) || month < 1 || month > 12 || day < 1 || day > 31) {
    return trimmed.slice(0, 10);
  }
  return `${day}-${month}-${year}`;
}

// ---- markdown (shared document → text; reused by exports & quick copy) ----
export function toMarkdown(d: DocData, st: DocStyle): string {
  const r = d.report;
  const app = resolveReportAppearance(st);
  const m = (c: number[], key: boolean) => ((st.citation === "full" || (st.citation === "key" && key)) && c.length ? " " + c.map((n) => `[${n}]`).join(" ") : "");
  const cav = (claimIds: string[]) => {
    const list = inlineCaveatsForClaims(r, claimIds, d.excluded);
    return list.length ? ` *(${list.join("; ")})*` : "";
  };
  const cleanSites = r.websites.map(sanitizeExternalLabel).filter(Boolean).join(", ");
  const out: string[] = [`# ${r.title}`, `*${r.modeLabel} · ${formatReportDate(r.researchDate)}${cleanSites ? ` · ${cleanSites}` : ""}${r.status === "partial" ? (isEvidenceOnlyReport(r) ? " · EVIDENCE-ONLY PARTIAL" : " · PARTIAL") : ""}*`];
  if (r.status === "partial") {
    out.push(`> **${isEvidenceOnlyReport(r) ? "Evidence-only partial report" : "Partial report"}:** ${sanitizeExternalLabel(r.partialReason ?? "Research did not complete.")} Do not treat as comprehensive.`);
  }
  if (st.showSummary && r.executiveSummary.text) out.push(`## Executive summary\n\n${r.executiveSummary.text}${m(r.executiveSummary.cites, true)}${cav(r.executiveSummary.claimIds)}`);
  if (r.keyFindings.length) out.push("## Key findings\n\n" + r.keyFindings.map((k) => `- ${k.text}${m(k.cites, true)}${cav(k.claimIds)}`).join("\n"));
  const vis = r.sections.filter((x) => !d.hidden.includes(x.id));
  vis.forEach((s, si) => {
    out.push(`## ${si + 1}. ${s.heading}\n\n` + s.blocks.map((b) => {
      switch (b.type) {
        case "paragraph": return b.text + m(b.cites, false) + cav(b.claimIds);
        case "subheading": return `### ${b.text}`;
        case "quote": return `> ${b.text}${m(b.cites, true)}${cav(b.claimIds)}`;
        case "bullets": return b.items.map((i) => `- ${i.text}${m(i.cites, false)}${cav(i.claimIds)}`).join("\n");
        case "numbered": return b.items.map((i, k) => `${k + 1}. ${i.text}${m(i.cites, false)}${cav(i.claimIds)}`).join("\n");
        case "callout": return `> **${b.tone === "warning" ? "Warning" : "Note"}:** ${b.text}${m(b.cites, true)}${cav(b.claimIds)}`;
        case "table": {
          const hasCell = b.cellClaims?.some((row) => row.some((c) => c.length > 0));
          const cap = b.caption || (!hasCell && b.cites.length) ? `*${b.caption ?? "Source"}*${!hasCell ? m(b.cites, true) : ""}\n\n` : "";
          return cap + `| ${b.columns.join(" | ")} |\n| ${b.columns.map(() => "---").join(" | ")} |\n` + b.rows.map((row, ri) => `| ${row.map((c, ci) => c + m(citesOf(r, b.cellClaims?.[ri]?.[ci] ?? []), true)).join(" | ")} |`).join("\n");
        }
        case "chart": return `**${b.title}**${b.unit ? ` (${b.unit})` : ""}\n` + b.data.map((x) => `- ${x.label}: ${x.value}${m(x.cites, true)}${cav(x.claimIds)}`).join("\n");
      }
    }).join("\n\n"));
  });
  const unattributedCaveats = materialUncertaintyNotes(r, app);
  if (unattributedCaveats.length) {
    out.push(unattributedCaveats.map((n) => `> **Evidence note:** ${n}`).join("\n"));
  }
  if (app.includeConflictingInformation && r.conflicts.length) out.push("## Conflicting information\n\n" + r.conflicts.map((c) => `**${c.topic}**\n` + c.values.map((v) => `- ${v.value} [${r.sources.find((s) => s.id === v.sourceId)?.n}]`).join("\n")).join("\n\n"));
  if (app.includeMissingInformation && r.missingInformation.length) out.push("## Missing information\n\n" + r.missingInformation.map((x) => `- ${x}`).join("\n"));
  if (app.includeResearchLimitations && r.limitations.length) out.push("## Research limitations\n\n" + r.limitations.map((x) => `- ${x}`).join("\n"));
  if (app.includeMethodology && r.methodology.length) out.push("## Research methodology & transparency\n\n" + r.methodology.map((x) => `- ${x}`).join("\n"));
  if (st.showSources && r.sources.length) out.push("## Sources\n\n" + r.sources.map((s) => {
    const href = safeHref(s.url);
    return `${s.n}. ${s.title.replace(/\s+/g, " ").trim()} — ${href ?? s.domain} (${s.domain}; accessed ${formatReportDate(s.accessDate)}${d.excluded.includes(s.id) ? "; EXCLUDED" : ""})`;
  }).join("\n"));
  return out.join("\n\n");
}

// ---- deterministic retrieval for chat (no vectors) ----
const tok = (s: string) => (s.toLowerCase().match(/[a-z0-9$]{3,}/g) ?? []);
export function sectionText(b: Block[]): string {
  return b.map((x) => ("text" in x ? x.text : "items" in x ? x.items.map((i) => i.text).join("; ") : "rows" in x ? [x.columns, ...x.rows].map((r) => r.join(" | ")).join("\n") : "data" in x ? x.data.map((d) => `${d.label}: ${d.value}`).join("; ") : "")).join("\n");
}
export function retrieve(d: DocData, question: string) {
  const r = d.report; const q = new Set(tok(question));
  const score = (t: string) => tok(t).filter((w) => q.has(w)).length;
  const secs = r.sections.map((s) => ({ s, t: sectionText(s.blocks), sc: 0 })).map((x) => ({ ...x, sc: score(x.s.heading) * 3 + score(x.t) })).sort((a, b) => b.sc - a.sc).slice(0, 4);
  const claims = r.claims.map((c) => ({ c, sc: score(c.text) })).sort((a, b) => b.sc - a.sc).slice(0, 12).map((x) => x.c);
  const need = new Set([...claims.map((c) => c.id), ...secs.flatMap((x) => x.s.blocks.flatMap(claimIdsOf))]);
  const useClaims = r.claims.filter((c) => need.has(c.id)).slice(0, 16);
  const srcIds = new Set(useClaims.flatMap((c) => c.sourceIds));
  const wantSources = /source|cite|citation|support|where/i.test(question);
  return {
    sections: secs.map((x) => ({ id: x.s.id, heading: x.s.heading, text: x.t.slice(0, 1500) })),
    claims: useClaims.map((c) => ({ id: c.id, text: c.text.slice(0, 500), status: c.status, excerpts: c.excerpts.slice(0, 2).map((e) => e.text.slice(0, 300)), sources: c.sourceIds.map((s) => r.sources.find((x) => x.id === s)).filter((x): x is SourceOut => !!x).map((x) => `[${x.n}] ${x.domain}`) })),
    sources: r.sources.filter((s) => srcIds.has(s.id) || wantSources).slice(0, 12).map((s) => ({ n: s.n, title: s.title.slice(0, 120), domain: s.domain, type: s.type, completeness: s.completeness })),
    conflicts: /conflict|differ|disagree|pric|plan|cost/i.test(question) ? r.conflicts.slice(0, 4).map((c) => ({ topic: c.topic, values: c.values.map((v) => v.value) })) : [],
    missing: /missing|gap|unknown|limit|lack/i.test(question) ? [...r.missingInformation.slice(0, 6), ...r.limitations.slice(0, 3)] : [],
    meta: { title: r.title, mode: r.modeLabel, websites: r.websites, partial: r.status === "partial" },
  };
}
