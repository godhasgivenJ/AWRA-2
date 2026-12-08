// Client-side A4 PDF document renderer (@react-pdf/renderer) with 6 shared design templates & local bundled fonts.
import React from "react";
import { Circle, Document, Font, Image, Line, Link, Page, Path, Polyline, Rect, Svg, Text, View, pdf } from "@react-pdf/renderer";
import {
  citesOf,
  formatReportDate,
  inlineCaveatsForClaims,
  isEvidenceOnlyReport,
  materialUncertaintyNotes,
  safeHref,
  sanitizeExternalLabel,
  STATUS_LABEL,
  type DocData,
  type DocStyle,
  type TemplateId,
} from "./doc";
import {
  buildTocEntries,
  completenessLabel,
  defaultExportOptions,
  formatAiDiagnosticsLines,
  formatSourceTitle,
  safeLogoDataUrl,
  showCite,
  sourceTypeLabel,
  splitWideTable,
  visibleSections,
  type ExportOptions,
} from "./export";
import type { Block } from "./schema";

let registeredBase = "";

/** Registers local bundled open-source WOFF fonts (Inter, IBM Plex Serif, IBM Plex Mono). Zero external requests. */
export function registerPdfFonts(baseUrl = "/fonts") {
  const base = baseUrl.replace(/\/+$/, "");
  if (registeredBase === base) return;
  registeredBase = base;
  Font.register({
    family: "AwraSans",
    fonts: [
      { src: `${base}/inter-400.woff`, fontWeight: 400 },
      { src: `${base}/inter-600.woff`, fontWeight: 600 },
      { src: `${base}/inter-400i.woff`, fontWeight: 400, fontStyle: "italic" },
    ],
  });
  Font.register({
    family: "AwraSerif",
    fonts: [
      { src: `${base}/plex-serif-400.woff`, fontWeight: 400 },
      { src: `${base}/plex-serif-600.woff`, fontWeight: 600 },
      { src: `${base}/plex-serif-400i.woff`, fontWeight: 400, fontStyle: "italic" },
    ],
  });
  Font.register({
    family: "AwraMono",
    fonts: [
      { src: `${base}/plex-mono-400.woff`, fontWeight: 400 },
      { src: `${base}/plex-mono-600.woff`, fontWeight: 600 },
    ],
  });
  // Break long URLs/identifiers at natural delimiters without hyphenating ordinary prose words.
  Font.registerHyphenationCallback((word) => {
    if (word.length <= 26 && !/[/?&=]/.test(word)) return [word];
    const parts = word.split(/(?<=[/\-_?&=.:])/g).filter(Boolean);
    return parts.flatMap((p) => (p.length > 26 ? p.match(/.{1,22}/g) ?? [p] : [p]));
  });
}

const SYMBOL_MAP: Record<string, string> = {
  "₹": "INR ", "₩": "KRW ", "₪": "ILS ", "₫": "VND ", "₴": "UAH ", "₦": "NGN ", "₱": "PHP ", "฿": "THB ",
  "→": "->", "←": "<-", "↔": "<->", "⇒": "=>", "≥": ">=", "≤": "<=", "≠": "!=", "≈": "~",
  "✓": "[ok]", "✔": "[ok]", "✗": "[x]", "⚠": "[!]", "●": "*", "◐": "*", "◇": "*", "○": "o", "✎": "[edited]",
};
const SYMBOL_RE = new RegExp(Object.keys(SYMBOL_MAP).map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "g");

/** Preserves Latin/Latin-ext & currency symbols; normalizes Unicode spaces/hyphens and never silently drops characters. */
export function safePdfText(input: string): string {
  return String(input ?? "")
    .replace(/[\u00A0\u2000-\u200A\u202F\u205F]/g, " ")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/[\u2010\u2011\u2012\u2212]/g, "-")
    .replace(SYMBOL_RE, (m) => SYMBOL_MAP[m] ?? m)
    // Replace remaining characters outside bundled Latin/Latin-Ext-A/General-Punctuation with explicit U+XXXX marker rather than corrupting glyphs.
    .replace(/[^\u0009\u000A\u000D\u0020-\u024F\u2010-\u2027\u2030-\u203A\u20AC\u2122]/g, (ch) => `[U+${ch.codePointAt(0)!.toString(16).toUpperCase()}]`);
}

export function hasNonBundledCharacters(text: string): boolean {
  const afterKnown = String(text ?? "")
    .replace(/[\u00A0\u2000-\u200A\u202F\u205F]/g, " ")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/[\u2010\u2011\u2012\u2212]/g, "-")
    .replace(SYMBOL_RE, "");
  return /[^\u0009\u000A\u000D\u0020-\u024F\u2010-\u2027\u2030-\u203A\u20AC\u2122]/.test(afterKnown);
}

type PdfTheme = {
  bodyFont: "AwraSans" | "AwraSerif";
  headingFont: "AwraSans" | "AwraSerif" | "AwraMono";
  marginH: number; // 51–60 pt (~18–21 mm)
  marginTop: number;
  marginBottom: number;
  titlePt: number; // 24–27 pt
  h1Pt: number; // 15–16.5 pt
  h2Pt: number; // 12–13 pt
  bodyPt: number; // 10–10.5 pt
  lineHeight: number;
  paraGap: number;
  sectionRule: boolean;
  uppercaseHeadings: boolean;
  summaryBox: boolean;
  defaultAccent: string;
};

export const PDF_TEMPLATES: Record<TemplateId, PdfTheme> = {
  minimal:      { bodyFont: "AwraSans",  headingFont: "AwraSans",  marginH: 52, marginTop: 58, marginBottom: 56, titlePt: 25, h1Pt: 15.5, h2Pt: 12.5, bodyPt: 10.4, lineHeight: 1.52, paraGap: 6.5, sectionRule: false, uppercaseHeadings: false, summaryBox: false, defaultAccent: "#18181b" },
  professional: { bodyFont: "AwraSans",  headingFont: "AwraSans",  marginH: 54, marginTop: 60, marginBottom: 58, titlePt: 26, h1Pt: 16,   h2Pt: 12.8, bodyPt: 10.6, lineHeight: 1.54, paraGap: 7.5, sectionRule: true,  uppercaseHeadings: false, summaryBox: false, defaultAccent: "#1d4ed8" },
  academic:     { bodyFont: "AwraSerif", headingFont: "AwraSerif", marginH: 58, marginTop: 60, marginBottom: 58, titlePt: 25, h1Pt: 15.5, h2Pt: 12.8, bodyPt: 10.8, lineHeight: 1.58, paraGap: 7.5, sectionRule: false, uppercaseHeadings: false, summaryBox: false, defaultAccent: "#7f1d1d" },
  corporate:    { bodyFont: "AwraSans",  headingFont: "AwraSans",  marginH: 54, marginTop: 60, marginBottom: 58, titlePt: 26, h1Pt: 15.5, h2Pt: 12.8, bodyPt: 10.5, lineHeight: 1.54, paraGap: 7.5, sectionRule: true,  uppercaseHeadings: true,  summaryBox: true,  defaultAccent: "#0f766e" },
  technology:   { bodyFont: "AwraSans",  headingFont: "AwraMono",  marginH: 52, marginTop: 58, marginBottom: 58, titlePt: 25, h1Pt: 15.5, h2Pt: 12.5, bodyPt: 10.4, lineHeight: 1.52, paraGap: 7,   sectionRule: true,  uppercaseHeadings: false, summaryBox: true,  defaultAccent: "#d96a32" },
  editorial:    { bodyFont: "AwraSerif", headingFont: "AwraSerif", marginH: 60, marginTop: 62, marginBottom: 60, titlePt: 27, h1Pt: 16.2, h2Pt: 13.2, bodyPt: 10.8, lineHeight: 1.62, paraGap: 8,   sectionRule: false, uppercaseHeadings: true,  summaryBox: false, defaultAccent: "#18181b" },
};

function colFlexWeights(columns: string[], rows: string[][]): number[] {
  return columns.map((col, ci) => {
    const maxLen = Math.max(col.length, ...rows.slice(0, 12).map((r) => (r[ci] ?? "").length), 4);
    return Math.min(2.6, Math.max(0.85, Math.sqrt(maxLen) / 2.6));
  });
}

export function AwraPdfDocument({ d, style, opts }: { d: DocData; style: DocStyle; opts?: Partial<ExportOptions> }) {
  const o = { ...defaultExportOptions(style), ...opts };
  const r = d.report;
  const T = PDF_TEMPLATES[o.template];
  const accent = o.template === "minimal" && o.accent === "#1d4ed8" ? T.defaultAccent : /^#[0-9a-fA-F]{6}$/.test(o.accent) ? o.accent : T.defaultAccent;
  const title = safePdfText(sanitizeExternalLabel(o.customTitle || r.title) || "AWRA Research Report");
  const secs = visibleSections(d);
  const logo = safeLogoDataUrl(o.logoDataUrl);
  const retrieved = r.sources.filter((s) => s.completeness !== "search_snippet_only").length;
  const cleanSites = r.websites.map(sanitizeExternalLabel).filter(Boolean).join(", ");
  const tocEntries = buildTocEntries(d, o);
  const unattributedCaveats = materialUncertaintyNotes(r, o);
  const diagLines = o.includeAiDiagnostics ? formatAiDiagnosticsLines(r) : [];

  const InlineCaveat = ({ ids }: { ids: string[] }) => {
    const list = inlineCaveatsForClaims(r, ids, d.excluded);
    if (!list.length) return null;
    return (
      <Text style={{ fontSize: 8.2, color: "#71717a", fontStyle: "italic" }}>
        {` (${safePdfText(list.join("; "))})`}
      </Text>
    );
  };

  const InlineCites = ({ ns, isKey }: { ns: number[]; isKey: boolean }) => {
    if (!showCite(style.citation, isKey) || !ns.length) return null;
    return (
      <>
        {ns.map((n) => {
          const src = r.sources.find((s) => s.n === n);
          const href = o.includeSources && src ? `#source-${n}` : (src && safeHref(src.url)) || "";
          const label = `[${n}]`;
          return href ? (
            <Link key={n} src={href} style={{ color: accent, fontSize: 8.2, textDecoration: "none", fontWeight: 600 }}>{` ${label}`}</Link>
          ) : (
            <Text key={n} style={{ color: accent, fontSize: 8.2, fontWeight: 600 }}>{` ${label}`}</Text>
          );
        })}
      </>
    );
  };

  const SectionHeading = ({ num, text }: { num?: number; text: string }) => (
    <View wrap={false} minPresenceAhead={70} style={{ marginTop: 11, marginBottom: 4, ...(T.sectionRule ? { borderBottomWidth: 1, borderBottomColor: accent, paddingBottom: 2.5 } : {}) }}>
      <Text style={{
        fontFamily: T.headingFont,
        fontWeight: 600,
        fontSize: T.uppercaseHeadings ? 11.2 : T.h1Pt,
        letterSpacing: T.uppercaseHeadings ? 0.9 : -0.2,
        color: "#111111",
      }}>
        {num ? <Text style={{ color: "#71717a", fontWeight: 400 }}>{`${num}. `}</Text> : null}
        {safePdfText(T.uppercaseHeadings ? text.toUpperCase() : text)}
      </Text>
    </View>
  );

  const PdfChart = ({ b }: { b: Extract<Block, { type: "chart" }> }) => {
    const W = 430, H = 135, pad = 28, n = Math.max(b.data.length, 1);
    const max = Math.max(...b.data.map((x) => x.value), 1);
    const x = (i: number) => pad + (i + 0.5) * ((W - pad * 2) / n);
    const y = (v: number) => H - 24 - (v / max) * (H - 46);
    const kind = b.kind ?? "bar";
    const total = b.data.reduce((s, item) => s + Math.max(item.value, 0), 0) || 1;
    let acc = 0;
    const allCites = [...new Set(b.data.flatMap((pt) => pt.cites))];
    return (
      <View wrap={false} style={{ marginVertical: 7, padding: 8, borderWidth: 0.75, borderColor: "#e4e4e7", borderRadius: 2 }}>
        <Text style={{ fontSize: 9, fontWeight: 600, marginBottom: 4, color: "#18181b" }}>
          {safePdfText(b.title)}{b.unit ? <Text style={{ fontWeight: 400, color: "#52525b" }}> · {safePdfText(b.unit)}</Text> : null}
          <InlineCites ns={allCites} isKey={true} />
        </Text>
        <Svg width={W} height={H} viewBox={`0 0 ${W} ${H}`}>
          <Line x1={pad} y1={H - 24} x2={W - pad} y2={H - 24} stroke="#d4d4d8" strokeWidth={0.75} />
          {kind === "bar" && b.data.map((pt, i) => (
            <React.Fragment key={i}>
              <Rect x={x(i) - 16} y={y(pt.value)} width={32} height={Math.max(1, H - 24 - y(pt.value))} fill={accent} opacity={0.86} />
            </React.Fragment>
          ))}
          {kind === "line" && (
            <>
              <Polyline fill="none" stroke={accent} strokeWidth={1.75} points={b.data.map((pt, i) => `${x(i)},${y(pt.value)}`).join(" ")} />
              {b.data.map((pt, i) => <Circle key={i} cx={x(i)} cy={y(pt.value)} r={3} fill={accent} />)}
            </>
          )}
          {kind === "pie" && b.data.map((pt, i) => {
            const a0 = (acc / total) * 2 * Math.PI;
            const a1 = ((acc += Math.max(pt.value, 0)) / total) * 2 * Math.PI;
            const big = a1 - a0 > Math.PI ? 1 : 0;
            const cx = 75, cy = 62, rad = 48;
            const dPath = `M${cx},${cy} L${cx + rad * Math.sin(a0)},${cy - rad * Math.cos(a0)} A${rad},${rad} 0 ${big} 1 ${cx + rad * Math.sin(a1)},${cy - rad * Math.cos(a1)} Z`;
            return <Path key={i} d={dPath} fill={accent} opacity={Math.max(0.28, 1 - (i % 5) * 0.16)} stroke="#ffffff" strokeWidth={1} />;
          })}
        </Svg>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 3 }}>
          {b.data.map((pt, i) => (
            <Text key={i} style={{ fontSize: 8.2, color: "#3f3f46" }}>
              {safePdfText(pt.label)}: <Text style={{ fontWeight: 600 }}>{pt.value}{b.unit ? ` ${safePdfText(b.unit)}` : ""}</Text>
              <InlineCites ns={pt.cites} isKey={true} />
            </Text>
          ))}
        </View>
      </View>
    );
  };

  const PdfBlock = ({ b }: { b: Block }) => {
    switch (b.type) {
      case "subheading":
        return (
          <View wrap={false} minPresenceAhead={55} style={{ marginTop: 9, marginBottom: 3 }}>
            <Text style={{ fontFamily: T.headingFont, fontSize: T.h2Pt, fontWeight: 600, color: "#18181b" }}>{safePdfText(b.text)}</Text>
          </View>
        );
      case "paragraph":
        return (
          <Text style={{ marginBottom: T.paraGap, lineHeight: T.lineHeight }}>
            {safePdfText(b.text)}<InlineCites ns={b.cites} isKey={false} /><InlineCaveat ids={b.claimIds} />
          </Text>
        );
      case "quote":
        return (
          <View style={{ borderLeftWidth: 2.5, borderLeftColor: accent, paddingLeft: 9, marginVertical: 5 }}>
            <Text style={{ fontStyle: "italic", color: "#3f3f46", lineHeight: T.lineHeight }}>
              {safePdfText(b.text)}<InlineCites ns={b.cites} isKey={true} /><InlineCaveat ids={b.claimIds} />
            </Text>
          </View>
        );
      case "callout":
        return (
          <View wrap={false} style={{
            borderLeftWidth: 3,
            borderLeftColor: b.tone === "warning" ? "#b45309" : accent,
            backgroundColor: b.tone === "warning" ? "#fffbeb" : "#f4f4f5",
            paddingVertical: 6,
            paddingHorizontal: 8,
            marginVertical: 5,
          }}>
            <Text style={{ lineHeight: T.lineHeight }}>
              <Text style={{ fontWeight: 600 }}>{b.tone === "warning" ? "Important: " : "Note: "}</Text>
              {safePdfText(b.text)}<InlineCites ns={b.cites} isKey={true} /><InlineCaveat ids={b.claimIds} />
            </Text>
          </View>
        );
      case "bullets":
      case "numbered":
        return (
          <View style={{ marginBottom: T.paraGap }}>
            {b.items.filter((i) => i.text.trim()).map((item, idx) => (
              <View key={idx} style={{ flexDirection: "row", marginBottom: 3, paddingLeft: 4 }}>
                <Text style={{ width: 16, color: "#52525b" }}>{b.type === "bullets" ? "• " : `${idx + 1}. `}</Text>
                <Text style={{ flex: 1, lineHeight: T.lineHeight }}>
                  {safePdfText(item.text)}<InlineCites ns={item.cites} isKey={false} /><InlineCaveat ids={item.claimIds} />
                </Text>
              </View>
            ))}
          </View>
        );
      case "table":
        return (
          <>
            {splitWideTable(b).map((tb, ti) => {
              const weights = colFlexWeights(tb.columns, tb.rows);
              const hasCellCites = tb.cellClaims?.some((row) => row.some((c) => c.length > 0));
              const showTableCite = !hasCellCites && tb.cites.length > 0;
              return (
                <View key={ti} style={{ marginVertical: 6 }}>
                  {(tb.caption || showTableCite) ? (
                    <Text style={{ fontSize: 8.5, color: "#52525b", marginBottom: 3 }}>
                      {tb.caption ? safePdfText(tb.caption) : "Source"}
                      {showTableCite ? <InlineCites ns={tb.cites} isKey={true} /> : null}
                    </Text>
                  ) : null}
                  <View style={{ borderTopWidth: 1, borderTopColor: accent }}>
                    {/* Repeating header row when a table spans multiple pages */}
                    <View fixed wrap={false} style={{ flexDirection: "row", backgroundColor: "#f8fafc", borderBottomWidth: 1.25, borderBottomColor: accent }}>
                      {tb.columns.map((col, ci) => (
                        <View key={ci} style={{ flex: weights[ci], paddingVertical: 4, paddingHorizontal: 5 }}>
                          <Text style={{ fontSize: 8.8, fontWeight: 600, color: "#18181b" }}>{safePdfText(col)}</Text>
                        </View>
                      ))}
                    </View>
                    {tb.rows.map((row, ri) => (
                      <View key={ri} wrap={false} style={{ flexDirection: "row", backgroundColor: ri % 2 === 1 ? "#fafafa" : "#ffffff", borderBottomWidth: 0.5, borderBottomColor: "#e4e4e7" }}>
                        {row.map((cell, ci) => {
                          const na = /^not available$/i.test(cell.trim());
                          const cellNs = citesOf(r, tb.cellClaims?.[ri]?.[ci] ?? []);
                          return (
                            <View key={ci} style={{ flex: weights[ci], paddingVertical: 3.5, paddingHorizontal: 5 }}>
                              <Text style={{ fontSize: 8.8, lineHeight: 1.36, color: na ? "#71717a" : "#18181b", fontStyle: na ? "italic" : "normal" }}>
                                {safePdfText(cell)}<InlineCites ns={cellNs} isKey={true} />
                              </Text>
                            </View>
                          );
                        })}
                      </View>
                    ))}
                  </View>
                </View>
              );
            })}
          </>
        );
      case "chart":
        return <PdfChart b={b} />;
    }
  };

  const brandLine = [o.orgName, o.includeBranding ? "AWRA" : ""].filter(Boolean).join("  ·  ");

  return (
    <Document
      title={title}
      author={o.orgName || (o.includeBranding ? "AWRA Research" : undefined)}
      subject={`${r.modeLabel} (${r.websites.join(", ")})`}
      creator="AWRA — AI Website Research Assistant"
    >
      <Page
        size="A4"
        style={{
          backgroundColor: "#ffffff",
          color: "#18181b",
          fontFamily: T.bodyFont,
          fontSize: T.bodyPt,
          paddingHorizontal: T.marginH,
          paddingTop: T.marginTop,
          paddingBottom: T.marginBottom,
        }}
      >
        {/* Subtle running header on pages 2+ */}
        <View
          fixed
          style={{
            position: "absolute",
            top: 22,
            left: T.marginH,
            right: T.marginH,
            flexDirection: "row",
            justifyContent: "space-between",
          }}
        >
          <Text
            style={{ fontSize: 7.8, color: "#71717a" }}
            render={({ pageNumber }) => (pageNumber > 1 ? safePdfText((brandLine ? brandLine + "  —  " : "") + title.slice(0, 68)) : "")}
          />
          <Text
            style={{ fontSize: 7.8, color: "#71717a", fontFamily: "AwraMono" }}
            render={({ pageNumber }) => (pageNumber > 1 ? formatReportDate(r.researchDate) : "")}
          />
        </View>

        {/* First-page report header */}
        <View style={{ borderBottomWidth: 1, borderBottomColor: "#e4e4e7", paddingBottom: 10, marginBottom: 10 }}>
          {(logo || brandLine) ? (
            <View style={{ flexDirection: "row", alignItems: "center", marginBottom: 6, gap: 6 }}>
              {logo ? <Image src={logo} style={{ height: 18, maxWidth: 90, objectFit: "contain" }} /> : null}
              {brandLine ? (
                <Text style={{ fontSize: 8, fontFamily: "AwraMono", color: "#52525b", letterSpacing: 0.8 }}>
                  {safePdfText(brandLine.toUpperCase())}
                </Text>
              ) : null}
            </View>
          ) : null}
          <Text style={{ fontFamily: T.headingFont, fontSize: T.titlePt, fontWeight: 600, lineHeight: 1.18, color: "#09090b" }}>
            {title}
          </Text>
          <Text style={{ marginTop: 5, fontSize: 8.5, fontFamily: "AwraMono", color: "#52525b" }}>
            {safePdfText(`${r.modeLabel}  ·  Prepared ${formatReportDate(r.researchDate)}${cleanSites ? `  ·  ${cleanSites}` : ""}  ·  ${r.depth.toUpperCase()} depth`)}
          </Text>
          {r.status === "partial" ? (
            <View style={{ marginTop: 6, borderLeftWidth: 3, borderLeftColor: "#b45309", backgroundColor: "#fffbeb", padding: 6 }}>
              <Text style={{ fontSize: 8.8, color: "#78350f" }}>
                <Text style={{ fontWeight: 600 }}>{isEvidenceOnlyReport(r) ? "Evidence-only partial report: " : "Partial report: "}</Text>
                {safePdfText(sanitizeExternalLabel(r.partialReason ?? "Research did not complete."))} Do not treat as comprehensive.
              </Text>
            </View>
          ) : null}
        </View>

        {/* Compact 2-column Table of contents (dynamic: reflects ONLY visible sections & enabled appendices) */}
        {o.includeToc && secs.length > 1 ? (
          <View wrap={tocEntries.length > 10} style={{ marginBottom: 8, paddingVertical: 6, paddingHorizontal: 9, backgroundColor: "#fafafa", borderWidth: 0.5, borderColor: "#e4e4e7" }}>
            <Text style={{ fontSize: 9, fontWeight: 600, marginBottom: 3, color: "#18181b" }}>Contents</Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap" }}>
              {tocEntries.map((entry, i) => (
                <View key={entry.id} style={{ flexDirection: "row", width: "50%", marginBottom: 2, paddingRight: 6 }}>
                  <Text style={{ width: 18, fontSize: 8.5, color: "#71717a", fontFamily: "AwraMono" }}>{`${i + 1}. `}</Text>
                  <Link src={`#${entry.id}`} style={{ fontSize: 8.6, color: accent, textDecoration: "none", flex: 1 }}>
                    {safePdfText(entry.label)}
                  </Link>
                </View>
              ))}
            </View>
          </View>
        ) : null}

        {/* Executive summary */}
        {o.includeSummary && r.executiveSummary.text.trim() ? (
          <View style={T.summaryBox ? { backgroundColor: "#f8fafc", borderLeftWidth: 3, borderLeftColor: accent, padding: 8, marginTop: 4 } : {}}>
            <View wrap={false}>
              <SectionHeading text="Executive summary" />
              <Text style={{ lineHeight: T.lineHeight }}>
                {safePdfText(r.executiveSummary.text.trim())}<InlineCites ns={r.executiveSummary.cites} isKey={true} /><InlineCaveat ids={r.executiveSummary.claimIds} />
              </Text>
            </View>
          </View>
        ) : null}

        {/* Key findings (heading glued to first finding to prevent orphaning) */}
        {r.keyFindings.length > 0 ? (
          <View>
            <View wrap={false}>
              <SectionHeading text="Key findings" />
              <View style={{ flexDirection: "row", marginBottom: 3, paddingLeft: 4 }}>
                <Text style={{ width: 14, color: accent, fontWeight: 600 }}>•</Text>
                <Text style={{ flex: 1, lineHeight: T.lineHeight }}>
                  {safePdfText(r.keyFindings[0].text)}<InlineCites ns={r.keyFindings[0].cites} isKey={true} /><InlineCaveat ids={r.keyFindings[0].claimIds} />
                </Text>
              </View>
            </View>
            {r.keyFindings.slice(1).map((k) => (
              <View key={k.id} wrap={false} style={{ flexDirection: "row", marginBottom: 3, paddingLeft: 4 }}>
                <Text style={{ width: 14, color: accent, fontWeight: 600 }}>•</Text>
                <Text style={{ flex: 1, lineHeight: T.lineHeight }}>
                  {safePdfText(k.text)}<InlineCites ns={k.cites} isKey={true} /><InlineCaveat ids={k.claimIds} />
                </Text>
              </View>
            ))}
          </View>
        ) : null}

        {/* Main report sections (heading glued to first block or first list item — zero orphaned headings) */}
        {secs.map((s, i) => {
          const first = s.blocks[0];
          const rest = s.blocks.slice(1);
          if (first && (first.type === "bullets" || first.type === "numbered")) {
            const validItems = first.items.filter((it) => it.text.trim());
            return (
              <View key={s.id} id={`section-${i + 1}`}>
                <View wrap={false}>
                  <SectionHeading num={i + 1} text={s.heading} />
                  {validItems[0] ? (
                    <View style={{ flexDirection: "row", marginBottom: 2.5, paddingLeft: 4 }}>
                      <Text style={{ width: 16, color: "#52525b" }}>{first.type === "bullets" ? "• " : "1. "}</Text>
                      <Text style={{ flex: 1, lineHeight: T.lineHeight }}>
                        {safePdfText(validItems[0].text)}<InlineCites ns={validItems[0].cites} isKey={false} />
                      </Text>
                    </View>
                  ) : null}
                </View>
                {validItems.slice(1).map((item, idx) => (
                  <View key={idx} wrap={false} style={{ flexDirection: "row", marginBottom: 2.5, paddingLeft: 4 }}>
                    <Text style={{ width: 16, color: "#52525b" }}>{first.type === "bullets" ? "• " : `${idx + 2}. `}</Text>
                    <Text style={{ flex: 1, lineHeight: T.lineHeight }}>
                      {safePdfText(item.text)}<InlineCites ns={item.cites} isKey={false} />
                    </Text>
                  </View>
                ))}
                {rest.map((b, bi) => <PdfBlock key={bi} b={b} />)}
              </View>
            );
          }
          const glueFirst = first && (first.type === "paragraph" || first.type === "quote" || first.type === "callout" || (first.type === "table" && first.rows.length <= 6));
          return (
            <View key={s.id} id={`section-${i + 1}`}>
              {glueFirst ? (
                <>
                  <View wrap={false}>
                    <SectionHeading num={i + 1} text={s.heading} />
                    <PdfBlock b={first} />
                  </View>
                  {rest.map((b, bi) => <PdfBlock key={bi} b={b} />)}
                </>
              ) : (
                <>
                  <SectionHeading num={i + 1} text={s.heading} />
                  {s.blocks.map((b, bi) => <PdfBlock key={bi} b={b} />)}
                </>
              )}
            </View>
          );
        })}

        {/* Material evidence caveats when optional appendices are hidden */}
        {unattributedCaveats.length > 0 ? (
          <View wrap={false} style={{ marginTop: 8, borderLeftWidth: 2.5, borderLeftColor: "#b45309", backgroundColor: "#fffbeb", paddingVertical: 5, paddingHorizontal: 8 }}>
            {unattributedCaveats.map((note, idx) => (
              <Text key={idx} style={{ fontSize: 8.8, color: "#78350f", marginBottom: idx < unattributedCaveats.length - 1 ? 2 : 0 }}>
                <Text style={{ fontWeight: 600 }}>Evidence note: </Text>
                {safePdfText(sanitizeExternalLabel(note))}
              </Text>
            ))}
          </View>
        ) : null}

        {/* Conflicting information (optional appendix) */}
        {o.includeConflictingInformation && r.conflicts.length > 0 ? (
          <View id="sec-conflicts">
            <View wrap={false}>
              <SectionHeading text="Conflicting information" />
              {r.conflicts[0] ? (
                <View style={{ marginBottom: 5, borderLeftWidth: 2, borderLeftColor: "#b45309", paddingLeft: 8 }}>
                  <Text style={{ fontWeight: 600, marginBottom: 1.5 }}>{safePdfText(r.conflicts[0].topic)}</Text>
                  {r.conflicts[0].values.map((v, vi) => {
                    const n = r.sources.find((s) => s.id === v.sourceId)?.n;
                    return (
                      <Text key={vi} style={{ fontSize: 9.2, marginBottom: 1 }}>
                        • {safePdfText(v.value)}{n ? <InlineCites ns={[n]} isKey={true} /> : null}
                        <Text style={{ color: "#71717a" }}> ({v.date ? `published ${formatReportDate(v.date)}` : `accessed ${formatReportDate(v.accessDate)}`})</Text>
                      </Text>
                    );
                  })}
                  <Text style={{ fontSize: 8.3, color: "#52525b", marginTop: 1 }}>{safePdfText(r.conflicts[0].note)}</Text>
                </View>
              ) : null}
            </View>
            {r.conflicts.slice(1).map((c) => (
              <View key={c.id} wrap={false} style={{ marginBottom: 5, borderLeftWidth: 2, borderLeftColor: "#b45309", paddingLeft: 8 }}>
                <Text style={{ fontWeight: 600, marginBottom: 1.5 }}>{safePdfText(c.topic)}</Text>
                {c.values.map((v, vi) => {
                  const n = r.sources.find((s) => s.id === v.sourceId)?.n;
                  return (
                    <Text key={vi} style={{ fontSize: 9.2, marginBottom: 1 }}>
                      • {safePdfText(v.value)}{n ? <InlineCites ns={[n]} isKey={true} /> : null}
                      <Text style={{ color: "#71717a" }}> ({v.date ? `published ${formatReportDate(v.date)}` : `accessed ${formatReportDate(v.accessDate)}`})</Text>
                    </Text>
                  );
                })}
                <Text style={{ fontSize: 8.3, color: "#52525b", marginTop: 1 }}>{safePdfText(c.note)}</Text>
              </View>
            ))}
          </View>
        ) : null}

        {/* Missing information (optional appendix) */}
        {o.includeMissingInformation && r.missingInformation.length > 0 ? (
          <View id="sec-missing">
            <View wrap={false}>
              <SectionHeading text="Missing information" />
              <View style={{ flexDirection: "row", marginBottom: 2.5, paddingLeft: 4 }}>
                <Text style={{ width: 14, color: "#52525b" }}>{"• "}</Text>
                <Text style={{ flex: 1, lineHeight: T.lineHeight }}>{safePdfText(r.missingInformation[0])}</Text>
              </View>
            </View>
            {r.missingInformation.slice(1).map((m, i) => (
              <View key={i} wrap={false} style={{ flexDirection: "row", marginBottom: 2.5, paddingLeft: 4 }}>
                <Text style={{ width: 14, color: "#52525b" }}>{"• "}</Text>
                <Text style={{ flex: 1, lineHeight: T.lineHeight }}>{safePdfText(m)}</Text>
              </View>
            ))}
          </View>
        ) : null}

        {/* Research limitations (optional appendix) */}
        {o.includeResearchLimitations && r.limitations.length > 0 ? (
          <View id="sec-limitations">
            <View wrap={false}>
              <SectionHeading text="Research limitations" />
              <View style={{ flexDirection: "row", marginBottom: 2.5, paddingLeft: 4 }}>
                <Text style={{ width: 14, color: "#52525b" }}>{"• "}</Text>
                <Text style={{ flex: 1, fontSize: 9.4, color: "#3f3f46", lineHeight: 1.44 }}>{safePdfText(sanitizeExternalLabel(r.limitations[0]))}</Text>
              </View>
            </View>
            {r.limitations.slice(1).map((m, i) => (
              <View key={i} wrap={false} style={{ flexDirection: "row", marginBottom: 2.5, paddingLeft: 4 }}>
                <Text style={{ width: 14, color: "#52525b" }}>{"• "}</Text>
                <Text style={{ flex: 1, fontSize: 9.4, color: "#3f3f46", lineHeight: 1.44 }}>{safePdfText(sanitizeExternalLabel(m))}</Text>
              </View>
            ))}
          </View>
        ) : null}

        {/* Methodology & transparency (optional appendix — research methodology only, separated from AI diagnostics) */}
        {o.includeMethodology && r.methodology.length > 0 ? (
          <View id="sec-methodology">
            <View wrap={false}>
              <SectionHeading text="Research methodology & transparency" />
              <View style={{ flexDirection: "row", marginBottom: 2.5, paddingLeft: 4 }}>
                <Text style={{ width: 14, color: "#52525b" }}>{"• "}</Text>
                <Text style={{ flex: 1, fontSize: 9.2, color: "#3f3f46", lineHeight: 1.42 }}>{safePdfText(sanitizeExternalLabel(r.methodology[0]))}</Text>
              </View>
            </View>
            {r.methodology.slice(1).map((m, i) => (
              <View key={i} wrap={false} style={{ flexDirection: "row", marginBottom: 2.5, paddingLeft: 4 }}>
                <Text style={{ width: 14, color: "#52525b" }}>{"• "}</Text>
                <Text style={{ flex: 1, fontSize: 9.2, color: "#3f3f46", lineHeight: 1.42 }}>{safePdfText(sanitizeExternalLabel(m))}</Text>
              </View>
            ))}
            <Text style={{ marginTop: 3, fontSize: 8.4, fontFamily: "AwraMono", color: "#52525b" }}>
              {safePdfText(`Sources: ${r.sources.length} (${retrieved} page/document reads, ${r.sources.length - retrieved} search snippets)  ·  Evidence: ` +
                (["SUPPORTED", "CORROBORATED", "SOURCE_REPORTED", "CONFLICTING", "INFERENCE", "UNVERIFIED"] as const)
                  .map((k) => `${STATUS_LABEL[k]} ${r.claims.filter((c) => c.status === k).length}`).join(", "))}
            </Text>
          </View>
        ) : null}

        {/* AI generation diagnostics (optional appendix — strictly separate from research narrative & methodology) */}
        {o.includeAiDiagnostics && diagLines.length > 0 ? (
          <View id="sec-diagnostics">
            <View wrap={false}>
              <SectionHeading text="AI generation diagnostics" />
              <View style={{ flexDirection: "row", marginBottom: 2.5, paddingLeft: 4 }}>
                <Text style={{ width: 120, fontSize: 8.6, color: "#52525b", fontWeight: 600 }}>{safePdfText(diagLines[0].label)}</Text>
                <Text style={{ flex: 1, fontSize: 8.6, fontFamily: "AwraMono", color: "#3f3f46" }}>{safePdfText(sanitizeExternalLabel(diagLines[0].value))}</Text>
              </View>
            </View>
            {diagLines.slice(1).map((g, i) => (
              <View key={i} wrap={false} style={{ flexDirection: "row", marginBottom: 2.5, paddingLeft: 4 }}>
                <Text style={{ width: 120, fontSize: 8.6, color: "#52525b", fontWeight: 600 }}>{safePdfText(g.label)}</Text>
                <Text style={{ flex: 1, fontSize: 8.6, fontFamily: "AwraMono", color: "#3f3f46" }}>{safePdfText(sanitizeExternalLabel(g.value))}</Text>
              </View>
            ))}
          </View>
        ) : null}

        {/* Source appendix (heading glued to source [1]) */}
        {o.includeSources && r.sources.length > 0 ? (
          <View id="sec-sources">
            {r.sources.map((s, si) => {
              const href = safeHref(s.url);
              const excluded = d.excluded.includes(s.id);
              const meta = [
                s.domain,
                sourceTypeLabel(s.type),
                s.publishedDate ? `Published ${formatReportDate(s.publishedDate)}` : "Publication date unknown",
                `Accessed ${formatReportDate(s.accessDate)}`,
                completenessLabel(s.completeness),
                excluded ? "Excluded by user" : "",
              ].filter(Boolean).join(" · ");
              const entry = (
                <View key={s.id} id={`source-${s.n}`} wrap={false} style={{ marginBottom: 4.5, paddingLeft: 2 }}>
                  <View style={{ flexDirection: "row" }}>
                    <Text style={{ width: 24, fontSize: 8.6, fontFamily: "AwraMono", fontWeight: 600, color: accent }}>{`[${s.n}] `}</Text>
                    <View style={{ flex: 1 }}>
                      <Text style={{ fontSize: 9, fontWeight: 600, color: excluded ? "#71717a" : "#18181b" }}>
                        {safePdfText(formatSourceTitle(s))}
                      </Text>
                      {href ? (
                        <Link src={href} style={{ fontSize: 8, fontFamily: "AwraMono", color: accent, textDecoration: "none", marginTop: 0.5 }}>
                          {safePdfText(href)}
                        </Link>
                      ) : null}
                      <Text style={{ fontSize: 7.8, color: "#52525b", marginTop: 0.5 }}>{safePdfText(meta)}</Text>
                      {o.includeExcerpts && s.excerpts.length > 0 ? (
                        <View style={{ marginTop: 2, borderLeftWidth: 1.5, borderLeftColor: "#d4d4d8", paddingLeft: 6 }}>
                          {s.excerpts.slice(0, 2).map((ex, ei) => (
                            <Text key={ei} style={{ fontSize: 7.8, color: "#52525b", fontStyle: "italic", marginBottom: 1 }}>
                              {safePdfText(ex.slice(0, 280))}
                            </Text>
                          ))}
                        </View>
                      ) : null}
                    </View>
                  </View>
                </View>
              );
              return si === 0 ? <View key={s.id} wrap={false}><SectionHeading text="Source appendix" />{entry}</View> : entry;
            })}
          </View>
        ) : null}

        {/* Subtle running footer */}
        <View
          fixed
          style={{
            position: "absolute",
            bottom: 22,
            left: T.marginH,
            right: T.marginH,
            flexDirection: "row",
            justifyContent: "space-between",
            borderTopWidth: 0.5,
            borderTopColor: "#e4e4e7",
            paddingTop: 4,
          }}
        >
          <Text style={{ fontSize: 7.8, color: "#71717a" }}>
            {safePdfText(o.includeSources ? (brandLine || "Research Report") : `${brandLine || "Research Report"} · Source appendix omitted`)}
          </Text>
          {o.includePageNumbers ? (
            <Text
              style={{ fontSize: 7.8, fontFamily: "AwraMono", color: "#52525b" }}
              render={({ pageNumber, totalPages }) => `Page ${pageNumber} of ${totalPages}`}
            />
          ) : null}
        </View>
      </Page>
    </Document>
  );
}

/** Generates a PDF Blob on demand without touching external services. */
export async function generatePdfBlob(d: DocData, style: DocStyle, opts?: Partial<ExportOptions>, fontBaseUrl = "/fonts"): Promise<Blob> {
  registerPdfFonts(fontBaseUrl);
  return pdf(<AwraPdfDocument d={d} style={style} opts={opts} />).toBlob();
}
