// Canonical multi-format export & JSON backup/import engine. Pure & client-safe; zero AI or network calls.
import { z } from "zod";
import {
  citesOf,
  defaultStyle,
  formatReportDate,
  inlineCaveatsForClaims,
  isEvidenceOnlyReport,
  materialUncertaintyNotes,
  recite,
  resolveReportAppearance,
  safeHref,
  sanitizeExternalLabel,
  STATUS_LABEL,
  TEMPLATES,
  type DocData,
  type DocStyle,
  type TemplateId,
} from "./doc";
import { CITATION_IDS, ReportSchema, type Block, type Report } from "./schema";
import { TEMPLATE_IDS } from "./settings";

const HEX_RE = /^#[0-9a-fA-F]{6}$/;
const SAFE_LOGO_RE = /^data:image\/(?:png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/;

export const ExportOptionsSchema = z.object({
  format: z.enum(["pdf", "markdown", "html", "json"]).default("pdf"),
  template: z.enum(TEMPLATE_IDS).default("professional"),
  accent: z.string().regex(HEX_RE).catch("#1d4ed8"),
  includeSummary: z.boolean().default(true),
  includeToc: z.boolean().default(true),
  includeMissingInformation: z.boolean().default(false),
  includeConflictingInformation: z.boolean().default(false),
  includeResearchLimitations: z.boolean().default(false),
  includeMethodology: z.boolean().default(false),
  includeAiDiagnostics: z.boolean().default(false),
  includeSources: z.boolean().default(true),
  includeExcerpts: z.boolean().default(false),
  includePageNumbers: z.boolean().default(true),
  includeBranding: z.boolean().default(true),
  orgName: z.string().trim().max(100).default(""),
  logoDataUrl: z.string().max(300_000).refine((v) => !v || SAFE_LOGO_RE.test(v), "Invalid logo data").catch(""),
  customTitle: z.string().trim().max(200).default(""),
});
export type ExportOptions = z.infer<typeof ExportOptionsSchema>;

export function defaultExportOptions(style?: Partial<DocStyle>): ExportOptions {
  const tpl: TemplateId = style?.template ?? "professional";
  const app = resolveReportAppearance(style);
  return ExportOptionsSchema.parse({
    template: tpl,
    accent: style?.accent && HEX_RE.test(style.accent) ? style.accent : TEMPLATES[tpl].accent,
    includeSummary: style?.showSummary ?? true,
    includeToc: style?.showToc ?? true,
    includeMissingInformation: app.includeMissingInformation,
    includeConflictingInformation: app.includeConflictingInformation,
    includeResearchLimitations: app.includeResearchLimitations,
    includeMethodology: app.includeMethodology,
    includeAiDiagnostics: app.includeAiDiagnostics,
    includeSources: style?.showSources ?? true,
  });
}

export const safeLogoDataUrl = (v?: string) => (v && v.length <= 300_000 && SAFE_LOGO_RE.test(v) ? v : "");

export function buildExportFilename(title: string, dateIso: string, ext: "pdf" | "md" | "html" | "json"): string {
  const slug = (title || "AWRA-Research-Report")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64) || "AWRA-Research-Report";
  const day = /^\d{4}-\d{2}-\d{2}/.exec(dateIso)?.[0] ?? new Date().toISOString().slice(0, 10);
  return `${slug}-${day}.${ext}`;
}

export function nonEmptyBlock(b: Block): boolean {
  if ("text" in b) return b.text.trim().length > 0;
  if ("items" in b) return b.items.some((i) => i.text.trim().length > 0);
  if (b.type === "table") return b.columns.length > 0 && b.rows.length > 0;
  if (b.type === "chart") return b.data.length > 0;
  return false;
}

export function visibleSections(d: DocData): Report["sections"] {
  return d.report.sections
    .filter((s) => !d.hidden.includes(s.id))
    .map((s) => ({ ...s, blocks: s.blocks.filter(nonEmptyBlock) }))
    .filter((s) => s.heading.trim().length > 0 && s.blocks.length > 0);
}

/** Splits comparison tables wider than 5 columns into readable sub-tables repeating column 0. */
export function splitWideTable(b: Extract<Block, { type: "table" }>, maxCols = 5): Extract<Block, { type: "table" }>[] {
  if (b.columns.length <= maxCols) return [b];
  const out: Extract<Block, { type: "table" }>[] = [];
  const step = maxCols - 1;
  for (let start = 1; start < b.columns.length; start += step) {
    const idxs = [0, ...Array.from({ length: Math.min(step, b.columns.length - start) }, (_, k) => start + k)];
    out.push({
      ...b,
      caption: `${b.caption ? b.caption + " " : ""}(columns ${start}–${idxs[idxs.length - 1]} of ${b.columns.length - 1})`,
      columns: idxs.map((i) => b.columns[i]),
      rows: b.rows.map((r) => idxs.map((i) => r[i] ?? "Not available")),
      cellClaims: b.cellClaims ? b.rows.map((_, ri) => idxs.map((i) => b.cellClaims?.[ri]?.[i] ?? [])) : undefined,
    });
  }
  return out;
}

export const showCite = (level: DocStyle["citation"], isKey: boolean) => level === "full" || (level === "key" && isKey);
const TYPE_LABEL: Record<string, string> = {
  official_website: "Official website", official_documentation: "Official documentation", news_article: "News article",
  independent_review: "Independent review", community_discussion: "Community discussion", public_pdf: "Public PDF", other_public: "Public web source",
};
export const sourceTypeLabel = (t: string) => TYPE_LABEL[t] ?? t.replace(/_/g, " ");
export const completenessLabel = (c: Report["sources"][number]["completeness"]) =>
  c === "search_snippet_only" ? "Search snippet only (page not read in full)" : c === "partial_page" ? "Partial webpage content" : "Full webpage content";

export function formatSourceTitle(s: Pick<Report["sources"][number], "title" | "domain" | "url">): string {
  const raw = String(s.title ?? "").replace(/\s+/g, " ").replace(/^https?:\/\/[^\s]+$/i, "").trim();
  if (raw && !/^(untitled|index|page)$/i.test(raw)) {
    return /^(home|welcome)$/i.test(raw) ? `${s.domain} — ${raw}` : raw;
  }
  return s.domain || "Public web source";
}

export function formatAiDiagnosticsLines(r: Report): { label: string; value: string }[] {
  const t = r.generationTelemetry;
  if (!t) {
    const attemptsSummary = r.usage.aiAttempts.length
      ? r.usage.aiAttempts
          .map((a) => `${a.provider}${a.model ? `/${a.model}` : ""} (${a.ok ? "ok" : a.code ?? "failed"})`)
          .join(", ")
      : "None recorded";
    return [
      { label: "AI attempts", value: `${r.usage.used.ai ?? 0}/${r.usage.limits.ai ?? 0} (${attemptsSummary})` },
      {
        label: "Operational budgets",
        value: `Pages ${r.usage.pagesRetrieved}/${r.usage.used.page ?? 0} attempted (limit ${r.usage.limits.page ?? 0}) · Searches ${r.usage.used.search ?? 0}/${r.usage.limits.search ?? 0}`,
      },
      {
        label: "Token usage",
        value: r.usage.reportedTokens
          ? `${r.usage.reportedTokens.toLocaleString()} reported`
          : `Not reported (~${r.usage.estInputTokens.toLocaleString()} estimated input)`,
      },
    ];
  }
  const modelsText = t.contributingModels.length
    ? t.contributingModels
        .map((m) =>
          m.respondingModel && m.respondingModel !== m.requestedModel
            ? `${m.provider} · ${m.requestedModel} (responded: ${m.respondingModel})`
            : `${m.provider} · ${m.requestedModel}`,
        )
        .join("; ")
    : t.primaryProvider
      ? `${t.primaryProvider}${t.primaryRequestedModel ? ` · ${t.primaryRequestedModel}` : ""}`
      : "None (evidence-only output)";
  const searchText = t.researchProviders.searchProvidersUsed.length
    ? `${t.researchProviders.searchProvidersUsed.join(", ")} (${t.researchProviders.searchAttempts} live${t.researchProviders.cachedSearchReuses ? `, ${t.researchProviders.cachedSearchReuses} cached` : ""})`
    : "None";
  const extractText = t.researchProviders.extractionProvidersUsed.length
    ? t.researchProviders.extractionProvidersUsed.join(", ")
    : "None recorded";
  const tokenParts: string[] = [];
  if (typeof t.actualTotalTokens === "number") {
    tokenParts.push(
      `${t.actualTotalTokens.toLocaleString()} actual reported` +
        (typeof t.actualInputTokens === "number" && typeof t.actualOutputTokens === "number"
          ? ` (${t.actualInputTokens.toLocaleString()} in / ${t.actualOutputTokens.toLocaleString()} out)`
          : ""),
    );
  }
  if (t.estimatedInputTokens > 0) {
    tokenParts.push(`~${t.estimatedInputTokens.toLocaleString()} estimated input`);
  }
  const dur = t.totalDurationMs >= 1000 ? `${(t.totalDurationMs / 1000).toFixed(1)}s` : `${t.totalDurationMs}ms`;
  return [
    { label: "Report generated by", value: modelsText },
    ...(t.executionOrder.length ? [{ label: "Provider execution order", value: t.executionOrder.join(" -> ") }] : []),
    { label: "Search provider", value: searchText },
    { label: "Website extraction", value: extractText },
    {
      label: "AI requests",
      value: `${t.totalAiRequests} total (${t.successfulAiRequests} succeeded, ${t.failedAiRequests} failed${t.recoveryAttempts ? `, ${t.recoveryAttempts} recovery` : ""})`,
    },
    {
      label: "Operational budgets",
      value: `Pages ${r.usage.pagesRetrieved}/${r.usage.used.page ?? 0} attempted (limit ${r.usage.limits.page ?? 0}) · Searches ${r.usage.used.search ?? 0}/${r.usage.limits.search ?? 0}`,
    },
    ...(tokenParts.length ? [{ label: "Token usage", value: tokenParts.join(" · ") }] : []),
    { label: "Generation time", value: dur },
  ];
}

export type TocEntry = { id: string; label: string; numbered?: number };

/** Builds TOC entries dynamically from ONLY visible main sections and enabled non-empty appendix sections. */
export function buildTocEntries(d: DocData, o: ExportOptions): TocEntry[] {
  const r = d.report;
  const secs = visibleSections(d);
  const entries: TocEntry[] = secs.map((s, i) => ({ id: `section-${i + 1}`, label: s.heading, numbered: i + 1 }));
  if (o.includeConflictingInformation && r.conflicts.length > 0) {
    entries.push({ id: "sec-conflicts", label: "Conflicting information" });
  }
  if (o.includeMissingInformation && r.missingInformation.length > 0) {
    entries.push({ id: "sec-missing", label: "Missing information" });
  }
  if (o.includeResearchLimitations && r.limitations.length > 0) {
    entries.push({ id: "sec-limitations", label: "Research limitations" });
  }
  if (o.includeMethodology && r.methodology.length > 0) {
    entries.push({ id: "sec-methodology", label: "Research methodology & transparency" });
  }
  if (o.includeAiDiagnostics) {
    entries.push({ id: "sec-diagnostics", label: "AI generation diagnostics" });
  }
  if (o.includeSources && r.sources.length > 0) {
    entries.push({ id: "sec-sources", label: "Sources" });
  }
  return entries;
}

// ---- Markdown export ----
export function exportMarkdown(d: DocData, style: DocStyle, opts?: Partial<ExportOptions>): string {
  const o = { ...defaultExportOptions(style), ...opts };
  const r = d.report;
  const title = sanitizeExternalLabel(o.customTitle || r.title) || "AWRA Research Report";
  const secs = visibleSections(d);
  const m = (c: number[], key: boolean) => (showCite(style.citation, key) && c.length ? " " + c.map((n) => `[${n}]`).join(" ") : "");
  const cav = (claimIds: string[]) => {
    const list = inlineCaveatsForClaims(r, claimIds, d.excluded);
    return list.length ? ` *(${list.join("; ")})*` : "";
  };
  const cleanSites = r.websites.map(sanitizeExternalLabel).filter(Boolean).join(", ");
  const partialTag = r.status === "partial" ? (isEvidenceOnlyReport(r) ? "EVIDENCE-ONLY PARTIAL REPORT" : "PARTIAL REPORT") : "";
  const headerMeta = [o.orgName, o.includeBranding ? "AWRA Research" : "", r.modeLabel, formatReportDate(r.researchDate), cleanSites, partialTag].filter(Boolean).join(" · ");
  const out: string[] = [`# ${title}`, `*${headerMeta}*`];
  if (r.status === "partial") {
    out.push(`> **${isEvidenceOnlyReport(r) ? "Evidence-only partial report" : "Partial report"}:** ${sanitizeExternalLabel(r.partialReason ?? "Research did not complete.")} Do not treat as comprehensive.`);
  }
  const tocEntries = buildTocEntries(d, o);
  if (o.includeToc && secs.length > 1) {
    out.push(
      "## Table of contents\n\n" +
        tocEntries.map((e, idx) => `${idx + 1}. [${e.label}](#${e.id})`).join("\n"),
    );
  }
  if (o.includeSummary && r.executiveSummary.text.trim()) {
    out.push(`## Executive summary\n\n${r.executiveSummary.text.trim()}${m(r.executiveSummary.cites, true)}${cav(r.executiveSummary.claimIds)}`);
  }
  if (r.keyFindings.length) {
    out.push("## Key findings\n\n" + r.keyFindings.map((k) => `- ${k.text}${m(k.cites, true)}${cav(k.claimIds)}`).join("\n"));
  }
  secs.forEach((s, si) => {
    const body = s.blocks.flatMap((b) => {
      switch (b.type) {
        case "paragraph": return [b.text + m(b.cites, false) + cav(b.claimIds)];
        case "subheading": return [`### ${b.text}`];
        case "quote": return [`> ${b.text}${m(b.cites, true)}${cav(b.claimIds)}`];
        case "bullets": return [b.items.filter((i) => i.text.trim()).map((i) => `- ${i.text}${m(i.cites, false)}${cav(i.claimIds)}`).join("\n")];
        case "numbered": return [b.items.filter((i) => i.text.trim()).map((i, k) => `${k + 1}. ${i.text}${m(i.cites, false)}${cav(i.claimIds)}`).join("\n")];
        case "callout": return [`> **${b.tone === "warning" ? "Important" : "Note"}:** ${b.text}${m(b.cites, true)}${cav(b.claimIds)}`];
        case "table": return splitWideTable(b).map((tb) => {
          const esc = (v: string) => v.replace(/\|/g, "\\|").replace(/\n+/g, " ");
          const hasCellCites = tb.cellClaims?.some((row) => row.some((c) => c.length > 0));
          const tableCite = !hasCellCites ? m(tb.cites, true) : "";
          const cap = tb.caption || tableCite ? `*${tb.caption ?? "Source"}*${tableCite}\n\n` : "";
          return cap + `| ${tb.columns.map(esc).join(" | ")} |\n| ${tb.columns.map(() => "---").join(" | ")} |\n` +
            tb.rows.map((row, ri) => `| ${row.map((c, ci) => esc(c) + m(citesOf(r, tb.cellClaims?.[ri]?.[ci] ?? []), true)).join(" | ")} |`).join("\n");
        });
        case "chart": return [`**${b.title}**${b.unit ? ` (${b.unit})` : ""}\n` + b.data.map((x) => `- ${x.label}: ${x.value}${b.unit ? ` ${b.unit}` : ""}${m(x.cites, true)}${cav(x.claimIds)}`).join("\n")];
      }
    }).join("\n\n");
    out.push(`<a id="section-${si + 1}"></a>\n## ${si + 1}. ${s.heading}\n\n${body}`);
  });
  const unattributedCaveats = materialUncertaintyNotes(r, o);
  if (unattributedCaveats.length) {
    out.push(unattributedCaveats.map((note) => `> **Evidence note:** ${sanitizeExternalLabel(note)}`).join("\n"));
  }
  if (o.includeConflictingInformation && r.conflicts.length) {
    out.push(`<a id="sec-conflicts"></a>\n## Conflicting information\n\n` + r.conflicts.map((c) => `**${c.topic}**\n` + c.values.map((v) => {
      const n = r.sources.find((s) => s.id === v.sourceId)?.n;
      return `- ${v.value}${n ? ` [${n}]` : ""} (${v.date ? `published ${formatReportDate(v.date)}` : `accessed ${formatReportDate(v.accessDate)}`})`;
    }).join("\n") + `\n*${c.note}*`).join("\n\n"));
  }
  if (o.includeMissingInformation && r.missingInformation.length) {
    out.push(`<a id="sec-missing"></a>\n## Missing information\n\n` + r.missingInformation.map((x) => `- ${x}`).join("\n"));
  }
  if (o.includeResearchLimitations && r.limitations.length) {
    out.push(`<a id="sec-limitations"></a>\n## Research limitations\n\n` + r.limitations.map((x) => `- ${sanitizeExternalLabel(x)}`).join("\n"));
  }
  if (o.includeMethodology && r.methodology.length) {
    out.push(`<a id="sec-methodology"></a>\n## Research methodology & transparency\n\n` + r.methodology.map((x) => `- ${sanitizeExternalLabel(x)}`).join("\n"));
  }
  if (o.includeAiDiagnostics) {
    const diagLines = formatAiDiagnosticsLines(r).map((g) => `- **${g.label}:** ${sanitizeExternalLabel(g.value)}`);
    if (diagLines.length) {
      out.push(`<a id="sec-diagnostics"></a>\n## AI generation diagnostics\n\n` + diagLines.join("\n"));
    }
  }
  if (o.includeSources && r.sources.length) {
    out.push(`<a id="sec-sources"></a>\n## Sources\n\n` + r.sources.map((s) => {
      const href = safeHref(s.url);
      const cleanTitle = formatSourceTitle(s);
      const link = href ? `[${href}](${href})` : s.domain;
      const meta = [s.domain, sourceTypeLabel(s.type), s.publishedDate ? `published ${formatReportDate(s.publishedDate)}` : "publication date unknown", `accessed ${formatReportDate(s.accessDate)}`, completenessLabel(s.completeness), d.excluded.includes(s.id) ? "EXCLUDED BY USER" : ""].filter(Boolean).join(" · ");
      const ex = o.includeExcerpts && s.excerpts.length ? "\n" + s.excerpts.map((t) => `   > ${t.replace(/\n+/g, " ")}`).join("\n") : "";
      return `${s.n}. **${cleanTitle}** — ${link}\n   *${meta}*${ex}`;
    }).join("\n\n"));
  }
  return out.join("\n\n") + "\n";
}

// ---- Standalone sanitized HTML export (zero scripts, strict CSP, escaped untrusted strings) ----
export function escapeHtml(s: string): string {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

const TPL_HTML: Record<TemplateId, { font: string; accent: string; maxW: string; line: string; hRule: boolean; hCaps: boolean; summaryBox: boolean }> = {
  minimal:      { font: "-apple-system, BlinkMacSystemFont, 'Inter', 'Segoe UI', sans-serif", accent: "#18181b", maxW: "44rem", line: "1.52", hRule: false, hCaps: false, summaryBox: false },
  professional: { font: "-apple-system, BlinkMacSystemFont, 'Inter', 'Segoe UI', sans-serif", accent: "#1d4ed8", maxW: "46rem", line: "1.58", hRule: true,  hCaps: false, summaryBox: false },
  academic:     { font: "Georgia, 'IBM Plex Serif', 'Times New Roman', serif",               accent: "#7f1d1d", maxW: "43rem", line: "1.65", hRule: false, hCaps: false, summaryBox: false },
  corporate:    { font: "-apple-system, BlinkMacSystemFont, 'Inter', 'Segoe UI', sans-serif", accent: "#0f766e", maxW: "47rem", line: "1.56", hRule: true,  hCaps: true,  summaryBox: true },
  technology:   { font: "-apple-system, BlinkMacSystemFont, 'Inter', sans-serif",             accent: "#d96a32", maxW: "47rem", line: "1.55", hRule: true,  hCaps: false, summaryBox: true },
  editorial:    { font: "Georgia, 'IBM Plex Serif', 'Times New Roman', serif",               accent: "#18181b", maxW: "42rem", line: "1.7",  hRule: false, hCaps: true,  summaryBox: false },
};

export function exportHtml(d: DocData, style: DocStyle, opts?: Partial<ExportOptions>): string {
  const o = { ...defaultExportOptions(style), ...opts };
  const r = d.report;
  const tpl = TPL_HTML[o.template];
  const accent = HEX_RE.test(o.accent) ? o.accent : tpl.accent;
  const title = sanitizeExternalLabel(o.customTitle || r.title) || "AWRA Research Report";
  const secs = visibleSections(d);
  const logo = safeLogoDataUrl(o.logoDataUrl);
  const cleanSites = r.websites.map(sanitizeExternalLabel).filter(Boolean).join(", ");

  const citeLinks = (ns: number[], isKey: boolean) => {
    if (!showCite(style.citation, isKey) || !ns.length) return "";
    return " " + ns.map((n) => {
      const s = r.sources.find((x) => x.n === n);
      const target = o.includeSources && s ? `#source-${n}` : (s && safeHref(s.url)) || "";
      const cls = s && d.excluded.includes(s.id) ? "cite excluded" : "cite";
      return target ? `<a class="${cls}" href="${escapeHtml(target)}"${target.startsWith("http") ? ' target="_blank" rel="noopener noreferrer nofollow"' : ""}>[${n}]</a>` : `<sup class="${cls}">[${n}]</sup>`;
    }).join(" ");
  };

  const renderChartSvg = (b: Extract<Block, { type: "chart" }>) => {
    const max = Math.max(...b.data.map((x) => x.value), 1);
    const W = 500, H = 170, pad = 32, n = b.data.length;
    const x = (i: number) => pad + (i + 0.5) * ((W - pad * 2) / n);
    const y = (v: number) => H - 30 - (v / max) * (H - 60);
    const kind = b.kind ?? "bar";
    let shapes = "";
    if (kind === "line") {
      shapes = `<polyline fill="none" stroke="${accent}" stroke-width="2" points="${b.data.map((pt, i) => `${x(i)},${y(pt.value)}`).join(" ")}"/>` +
        b.data.map((pt, i) => `<circle cx="${x(i)}" cy="${y(pt.value)}" r="3.5" fill="${accent}"/><text x="${x(i)}" y="${y(pt.value) - 7}" text-anchor="middle" font-size="10" fill="#18181b">${escapeHtml(String(pt.value))}</text><text x="${x(i)}" y="${H - 12}" text-anchor="middle" font-size="10" fill="#52525b">${escapeHtml(pt.label.slice(0, 18))}</text>`).join("");
    } else {
      shapes = b.data.map((pt, i) => `<rect x="${x(i) - 18}" y="${y(pt.value)}" width="36" height="${Math.max(1, H - 30 - y(pt.value))}" fill="${accent}" opacity="0.88"/><text x="${x(i)}" y="${y(pt.value) - 5}" text-anchor="middle" font-size="10" fill="#18181b">${escapeHtml(String(pt.value))}</text><text x="${x(i)}" y="${H - 12}" text-anchor="middle" font-size="10" fill="#52525b">${escapeHtml(pt.label.slice(0, 18))}</text>`).join("");
    }
    return `<figure class="chart"><figcaption>${escapeHtml(b.title)}${b.unit ? ` <span class="muted">· ${escapeHtml(b.unit)}</span>` : ""}${citeLinks([...new Set(b.data.flatMap((pt) => pt.cites))], true)}</figcaption><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${escapeHtml(b.title)}">${shapes}</svg></figure>`;
  };

  const caveatHtml = (claimIds: string[]) => {
    const list = inlineCaveatsForClaims(r, claimIds, d.excluded);
    return list.length ? ` <span class="muted">(${escapeHtml(list.join("; "))})</span>` : "";
  };

  const renderBlock = (b: Block): string => {
    switch (b.type) {
      case "subheading": return `<h3>${escapeHtml(b.text)}</h3>`;
      case "paragraph": return `<p>${escapeHtml(b.text)}${citeLinks(b.cites, false)}${caveatHtml(b.claimIds)}</p>`;
      case "quote": return `<blockquote>${escapeHtml(b.text)}${citeLinks(b.cites, true)}${caveatHtml(b.claimIds)}</blockquote>`;
      case "callout": return `<div class="callout ${b.tone}"><strong>${b.tone === "warning" ? "Important: " : "Note: "}</strong>${escapeHtml(b.text)}${citeLinks(b.cites, true)}${caveatHtml(b.claimIds)}</div>`;
      case "bullets": return `<ul>${b.items.filter((i) => i.text.trim()).map((i) => `<li>${escapeHtml(i.text)}${citeLinks(i.cites, false)}${caveatHtml(i.claimIds)}</li>`).join("")}</ul>`;
      case "numbered": return `<ol>${b.items.filter((i) => i.text.trim()).map((i) => `<li>${escapeHtml(i.text)}${citeLinks(i.cites, false)}${caveatHtml(i.claimIds)}</li>`).join("")}</ol>`;
      case "table": return splitWideTable(b).map((tb) => {
        const hasCellCites = tb.cellClaims?.some((row) => row.some((c) => c.length > 0));
        const tableCite = !hasCellCites ? citeLinks(tb.cites, true) : "";
        return `<div class="table-wrap">${tb.caption || tableCite ? `<p class="caption">${escapeHtml(tb.caption ?? "Source")}${tableCite}</p>` : ""}<table><thead><tr>${tb.columns.map((c) => `<th>${escapeHtml(c)}</th>`).join("")}</tr></thead><tbody>${tb.rows.map((row, ri) => `<tr>${row.map((cell, ci) => `<td${/^not available$/i.test(cell) ? ' class="na"' : ""}>${escapeHtml(cell)}${citeLinks(citesOf(r, tb.cellClaims?.[ri]?.[ci] ?? []), true)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
      }).join("");
      case "chart": return renderChartSvg(b);
    }
  };

  const retrieved = r.sources.filter((s) => s.completeness !== "search_snippet_only").length;
  const tocEntries = buildTocEntries(d, o);
  const unattributedCaveats = materialUncertaintyNotes(r, o);
  const diagLines = o.includeAiDiagnostics ? formatAiDiagnosticsLines(r) : [];
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<title>${escapeHtml(title)}</title>
<style>
  :root { --accent: ${accent}; }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 2.5rem 1.25rem 4rem; background: #fff; color: #18181b; font-family: ${tpl.font}; line-height: ${tpl.line}; font-size: 15.5px; }
  main { max-width: ${tpl.maxW}; margin: 0 auto; }
  header.doc-head { border-bottom: 1px solid #e4e4e7; padding-bottom: 1rem; margin-bottom: 1.5rem; }
  .brand { display: flex; align-items: center; gap: 0.6rem; font-size: 0.78rem; color: #52525b; letter-spacing: 0.04em; text-transform: uppercase; margin-bottom: 0.5rem; }
  .brand img { max-height: 24px; width: auto; }
  h1 { font-size: 2rem; line-height: 1.18; margin: 0 0 0.45rem; letter-spacing: -0.02em; }
  h2 { font-size: ${tpl.hCaps ? "0.95rem" : "1.22rem"}; ${tpl.hCaps ? "text-transform: uppercase; letter-spacing: 0.07em;" : ""} ${tpl.hRule ? "border-bottom: 1.5px solid var(--accent); padding-bottom: 0.25rem;" : ""} margin: 2rem 0 0.65rem; page-break-after: avoid; }
  h3 { font-size: 1.02rem; margin: 1.2rem 0 0.4rem; page-break-after: avoid; }
  p, ul, ol, blockquote, .callout, .table-wrap, figure { margin: 0.6rem 0; }
  ul, ol { padding-left: 1.35rem; }
  li { margin: 0.25rem 0; }
  .meta, .muted, .caption { color: #52525b; font-size: 0.84rem; }
  .summary-box { ${tpl.summaryBox ? "background: #f8fafc; border-left: 3px solid var(--accent); padding: 0.85rem 1rem;" : ""} }
  .toc ol { padding-left: 1.25rem; font-size: 0.9rem; }
  a { color: var(--accent); text-decoration: none; word-break: break-word; }
  a:hover { text-decoration: underline; }
  .cite { font-size: 0.74em; vertical-align: super; font-weight: 600; margin-left: 1px; }
  .excluded { text-decoration: line-through; opacity: 0.55; }
  blockquote { border-left: 3px solid var(--accent); padding-left: 0.9rem; color: #3f3f46; font-style: italic; }
  .callout { border-left: 4px solid var(--accent); background: #f4f4f5; padding: 0.65rem 0.85rem; font-size: 0.94rem; }
  .callout.warning { border-color: #b45309; background: #fffbeb; }
  .table-wrap { overflow-x: auto; }
  table { width: 100%; border-collapse: collapse; font-size: 0.9rem; }
  th, td { border-bottom: 1px solid #e4e4e7; padding: 0.45rem 0.55rem; text-align: left; vertical-align: top; }
  th { border-bottom: 2px solid var(--accent); font-weight: 600; background: #fafafa; }
  td.na { color: #71717a; font-style: italic; }
  figure.chart svg { max-width: 30rem; width: 100%; height: auto; display: block; margin-top: 0.35rem; }
  dl.kv { display: grid; grid-template-columns: auto 1fr; gap: 0.25rem 1rem; font-size: 0.88rem; }
  dl.kv dt { color: #52525b; }
  dl.kv dd { margin: 0; }
  .sources li { margin-bottom: 0.65rem; font-size: 0.88rem; }
  .src-ex { border-left: 2px solid #d4d4d8; padding-left: 0.6rem; margin-top: 0.25rem; font-size: 0.82rem; color: #52525b; }
  @media print { body { padding: 0; font-size: 10.5pt; } }
</style>
</head>
<body>
<main>
  <header class="doc-head">
    ${(logo || o.orgName || o.includeBranding) ? `<div class="brand">${logo ? `<img src="${logo}" alt="Logo">` : ""}${o.orgName ? `<span>${escapeHtml(o.orgName)}</span>` : ""}${o.orgName && o.includeBranding ? "<span>·</span>" : ""}${o.includeBranding ? "<span>AWRA</span>" : ""}</div>` : ""}
    <h1>${escapeHtml(title)}</h1>
    <p class="meta">${escapeHtml(r.modeLabel)} · Prepared ${escapeHtml(formatReportDate(r.researchDate))}${cleanSites ? ` · ${escapeHtml(cleanSites)}` : ""} · ${escapeHtml(r.depth)} depth</p>
    ${r.status === "partial" ? `<div class="callout warning"><strong>${isEvidenceOnlyReport(r) ? "Evidence-only partial report:" : "Partial report:"}</strong> ${escapeHtml(sanitizeExternalLabel(r.partialReason ?? "Research did not complete."))} Do not treat as comprehensive.</div>` : ""}
  </header>
  ${o.includeToc && secs.length > 1 ? `<nav class="toc" aria-label="Table of contents"><h2>Contents</h2><ol>${tocEntries.map((e) => `<li><a href="#${escapeHtml(e.id)}">${escapeHtml(e.label)}</a></li>`).join("")}</ol></nav>` : ""}
  ${o.includeSummary && r.executiveSummary.text.trim() ? `<section class="summary-box"><h2>Executive summary</h2><p>${escapeHtml(r.executiveSummary.text.trim())}${citeLinks(r.executiveSummary.cites, true)}${caveatHtml(r.executiveSummary.claimIds)}</p></section>` : ""}
  ${r.keyFindings.length ? `<section><h2>Key findings</h2><ul>${r.keyFindings.map((k) => `<li>${escapeHtml(k.text)}${citeLinks(k.cites, true)}${caveatHtml(k.claimIds)}</li>`).join("")}</ul></section>` : ""}
  ${secs.map((s, i) => `<section id="section-${i + 1}"><h2>${i + 1}. ${escapeHtml(s.heading)}</h2>${s.blocks.map(renderBlock).join("")}</section>`).join("")}
  ${unattributedCaveats.length ? `<div class="callout warning">${unattributedCaveats.map((n) => `<p><strong>Evidence note:</strong> ${escapeHtml(sanitizeExternalLabel(n))}</p>`).join("")}</div>` : ""}
  ${o.includeConflictingInformation && r.conflicts.length ? `<section id="sec-conflicts"><h2>Conflicting information</h2>${r.conflicts.map((c) => `<p><strong>${escapeHtml(c.topic)}</strong></p><ul>${c.values.map((v) => { const n = r.sources.find((s) => s.id === v.sourceId)?.n; return `<li>${escapeHtml(v.value)}${n ? citeLinks([n], true) : ""} <span class="muted">(${escapeHtml(v.date ? `published ${formatReportDate(v.date)}` : `accessed ${formatReportDate(v.accessDate)}`)})</span></li>`; }).join("")}</ul><p class="muted">${escapeHtml(c.note)}</p>`).join("")}</section>` : ""}
  ${o.includeMissingInformation && r.missingInformation.length ? `<section id="sec-missing"><h2>Missing information</h2><ul>${r.missingInformation.map((m) => `<li>${escapeHtml(m)}</li>`).join("")}</ul></section>` : ""}
  ${o.includeResearchLimitations && r.limitations.length ? `<section id="sec-limitations"><h2>Research limitations</h2><ul>${r.limitations.map((m) => `<li>${escapeHtml(sanitizeExternalLabel(m))}</li>`).join("")}</ul></section>` : ""}
  ${o.includeMethodology && r.methodology.length ? `<section id="sec-methodology"><h2>Research methodology &amp; transparency</h2><ul>${r.methodology.map((m) => `<li>${escapeHtml(sanitizeExternalLabel(m))}</li>`).join("")}</ul><dl class="kv"><dt>Sources collected</dt><dd>${r.sources.length} (${retrieved} page/document reads, ${r.sources.length - retrieved} search snippets only)</dd><dt>Evidence breakdown</dt><dd>${escapeHtml((["SUPPORTED", "CORROBORATED", "SOURCE_REPORTED", "CONFLICTING", "INFERENCE", "UNVERIFIED"] as const).map((k) => `${STATUS_LABEL[k]}: ${r.claims.filter((c) => c.status === k).length}`).join(" · "))}</dd></dl></section>` : ""}
  ${o.includeAiDiagnostics && diagLines.length ? `<section id="sec-diagnostics"><h2>AI generation diagnostics</h2><dl class="kv">${diagLines.map((g) => `<dt>${escapeHtml(g.label)}</dt><dd>${escapeHtml(sanitizeExternalLabel(g.value))}</dd>`).join("")}</dl></section>` : ""}
  ${o.includeSources && r.sources.length ? `<section id="sec-sources" class="sources"><h2>Sources</h2><ol>${r.sources.map((s) => {
    const href = safeHref(s.url);
    const cleanTitle = formatSourceTitle(s);
    return `<li id="source-${s.n}" value="${s.n}"${d.excluded.includes(s.id) ? ' class="excluded"' : ""}><strong>${escapeHtml(cleanTitle)}</strong> — ${href ? `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer nofollow">${escapeHtml(href)}</a>` : escapeHtml(s.domain)}<div class="muted">${escapeHtml([s.domain, sourceTypeLabel(s.type), s.publishedDate ? `published ${formatReportDate(s.publishedDate)}` : "publication date unknown", `accessed ${formatReportDate(s.accessDate)}`, completenessLabel(s.completeness)].join(" · "))}</div>${o.includeExcerpts ? s.excerpts.map((ex) => `<div class="src-ex">${escapeHtml(ex)}</div>`).join("") : ""}</li>`;
  }).join("")}</ol></section>` : ""}
</main>
</body>
</html>\n`;
}

// ---- JSON export & validated import (schema versioned, zero secrets) ----
export const DocStyleSchema = z.object({
  template: z.enum(TEMPLATE_IDS).default("professional"),
  accent: z.string().regex(HEX_RE).catch("#1d4ed8"),
  font: z.enum(["sans", "serif", "mono"]).default("sans"),
  size: z.enum(["sm", "md", "lg"]).default("md"),
  showSummary: z.boolean().default(true),
  showToc: z.boolean().default(true),
  showSources: z.boolean().default(true),
  citation: z.enum(CITATION_IDS).default("key"),
  showMissing: z.boolean().optional(),
  showConflicts: z.boolean().optional(),
  showLimitations: z.boolean().optional(),
  showMethodology: z.boolean().optional(),
  showDiagnostics: z.boolean().optional(),
});

export const ExportBundleSchema = z.object({
  schemaVersion: z.literal("awra.report.v1"),
  exportedAt: z.string(),
  doc: z.object({
    report: ReportSchema,
    hidden: z.array(z.string().max(100)).max(100).default([]),
    excluded: z.array(z.string().max(100)).max(200).default([]),
  }),
  style: DocStyleSchema.optional(),
  exportOptions: ExportOptionsSchema.partial().optional(),
});
export type ExportBundle = z.infer<typeof ExportBundleSchema>;

export function exportJson(d: DocData, style: DocStyle, opts?: Partial<ExportOptions>): string {
  const cleanOpts = opts ? ExportOptionsSchema.partial().parse(opts) : undefined;
  const bundle: ExportBundle = {
    schemaVersion: "awra.report.v1",
    exportedAt: new Date().toISOString(),
    doc: { report: d.report, hidden: d.hidden, excluded: d.excluded },
    style: DocStyleSchema.parse(style),
    exportOptions: cleanOpts,
  };
  return JSON.stringify(bundle, null, 2) + "\n";
}

export const MAX_IMPORT_BYTES = 5 * 1024 * 1024;

function sanitizeImportedReport(r: Report): Report {
  return recite({
    ...r,
    websites: r.websites.map(sanitizeExternalLabel).filter(Boolean),
    sources: r.sources.map((s) => ({
      ...s,
      title: formatSourceTitle(s),
      url: safeHref(s.url) ?? "",
      canonicalUrl: safeHref(s.canonicalUrl) ?? "",
    })),
  });
}

/** Validates untrusted JSON backup (either full awra.report.v1 bundle or bare Report JSON). */
export function parseImportedJson(rawText: string): ExportBundle {
  if (!rawText || rawText.length > MAX_IMPORT_BYTES) {
    throw new Error("File is empty or exceeds the 5 MB safety limit.");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error("File is not valid JSON.");
  }
  const asBundle = ExportBundleSchema.safeParse(parsed);
  if (asBundle.success) {
    return {
      ...asBundle.data,
      doc: { ...asBundle.data.doc, report: sanitizeImportedReport(asBundle.data.doc.report) },
    };
  }
  const asReport = ReportSchema.safeParse(parsed);
  if (asReport.success) {
    const rep = sanitizeImportedReport(asReport.data);
    return {
      schemaVersion: "awra.report.v1",
      exportedAt: new Date().toISOString(),
      doc: { report: rep, hidden: [], excluded: [] },
      style: defaultStyle(rep.citationStyle),
    };
  }
  throw new Error("JSON does not match the AWRA report schema.");
}
