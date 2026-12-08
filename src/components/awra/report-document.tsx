"use client";
import { ArrowDown, ArrowUp, Eye, EyeOff, Loader2, RotateCw, Sparkles, Trash2 } from "lucide-react";
import { Fragment, useState } from "react";
import {
  bulletsFromText,
  addBlock,
  citesOf,
  flagsFor,
  FONTS,
  formatReportDate,
  inlineCaveatsForClaims,
  isEvidenceOnlyReport,
  materialUncertaintyNotes,
  removeBlock,
  removeSection,
  moveSection,
  renameSection,
  resolveReportAppearance,
  safeHref,
  setBlock,
  setCell,
  setFinding,
  setSummary,
  setTitle,
  STATUS_LABEL,
  STATUS_MARK,
  TEMPLATES,
  toggleHidden,
  worstStatus,
  type DocData,
  type DocStyle,
} from "@/lib/awra/doc";
import { buildTocEntries, defaultExportOptions, formatAiDiagnosticsLines, formatSourceTitle } from "@/lib/awra/export";
import { BUDGETS } from "@/lib/awra/modes";
import type { Block, Report } from "@/lib/awra/schema";

export type AiUi = {
  busy: string | null; disabledReason: string | null;
  pending: { secId: string; blocks: Block[]; gaps: string[]; action: string } | null;
  run: (secId: string, action: string, instruction?: string) => void; cancel: () => void;
  accept: () => void; reject: () => void; restore: (secId: string) => void; canRestore: (secId: string) => boolean;
};
export type RetryAnalysisUi = {
  running: boolean;
  stageLabel?: string;
  disabledReason: string | null;
  onRetry: () => void;
  onCancel: () => void;
};
type Props = { d: DocData; style: DocStyle; editing: boolean; activeN: number | null; onCite: (n: number) => void; commit: (n: DocData, key?: string) => void; ai: AiUi; retryUi?: RetryAnalysisUi };

const ACTIONS: [string, string][] = [["rewrite", "Rewrite"], ["shorten", "Shorten"], ["expand", "Expand"], ["simplify", "Simplify"], ["professional", "Make professional"], ["clarity", "Improve clarity"], ["bullets", "Convert to bullets"], ["paragraphs", "Convert to paragraphs"], ["custom", "Custom instruction…"]];

function Cites({ ns, p }: { ns: number[]; p: Pick<Props, "onCite" | "activeN" | "style" | "d"> & { key?: boolean } }) {
  const show = p.style.citation === "full" || (p.style.citation === "key" && p.key);
  if (!show || !ns.length) return null;
  return <>{ns.map((n) => {
    const src = p.d.report.sources.find((s) => s.n === n);
    return <Fragment key={n}>{" "}<button type="button" onClick={() => p.onCite(n)} aria-label={`Source ${n}`} title={src?.title}
      className={`mx-0.5 inline-flex items-center rounded px-1 align-super text-[0.74em] font-semibold transition-colors hover:underline ${src && p.d.excluded.includes(src.id) ? "line-through opacity-50" : ""} ${p.activeN === n ? "bg-[color-mix(in_srgb,var(--doc-accent)_18%,transparent)]" : "bg-black/[0.04]"}`}
      style={{ color: "var(--doc-accent)" }}>[{n}]</button></Fragment>;
  })}</>;
}

function Marks({ r, d, ids, edited }: { r: Report; d: DocData; ids: string[]; edited?: boolean }) {
  const f = flagsFor(r, d.excluded, ids, edited);
  const st = worstStatus(r, ids);
  const userEdited = ids.some((id) => r.claims.find((c) => c.id === id)?.userEdited);
  const caveats = inlineCaveatsForClaims(r, ids, d.excluded);
  if (!ids.length) return null;
  return (
    <span className="ml-1.5 select-none text-[0.74em] opacity-70">
      {st && <span title={STATUS_LABEL[st]}>{STATUS_MARK[st]}</span>}
      {userEdited && <span title={STATUS_LABEL.USER_EDITED} className="ml-0.5">{STATUS_MARK.USER_EDITED}</span>}
      {caveats.length > 0 && (
        <span className="ml-1 italic text-[#7c3d0c]">({caveats.join("; ")})</span>
      )}
      {f.edited && <span title="Edited: cited sources may no longer support this text" className="ml-0.5">· edited, recheck citations</span>}
      {f.excludedSome && !f.excludedAll && <span className="ml-0.5">· some sources excluded</span>}
    </span>
  );
}

const Auto = ({ value, onChange, rows, label }: { value: string; onChange: (v: string) => void; rows?: number; label: string }) => (
  <textarea aria-label={label} value={value} rows={rows ?? Math.max(2, value.split("\n").length + Math.floor(value.length / 85))} onChange={(e) => onChange(e.target.value)}
    className="w-full resize-y rounded-md border border-black/20 bg-transparent p-2 leading-relaxed outline-none focus:border-[color:var(--doc-accent)]" />
);

function Chart({ b }: { b: Extract<Block, { type: "chart" }> }) {
  const max = Math.max(...b.data.map((x) => x.value), 1); const W = 500, H = 180, pad = 30; const n = b.data.length; const kind = b.kind ?? "bar";
  const x = (i: number) => pad + (i + 0.5) * ((W - pad * 2) / n); const y = (v: number) => H - 30 - (v / max) * (H - 60);
  const total = b.data.reduce((s, d) => s + Math.max(d.value, 0), 0) || 1; let acc = 0;
  return (
    <figure className="my-4">
      <figcaption className="mb-1.5 text-[0.86em] font-medium">{b.title}{b.unit ? <span className="font-normal opacity-60"> · {b.unit}</span> : null}</figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={b.title} className="w-full max-w-lg">
        {kind === "bar" && b.data.map((d, i) => (<g key={i}><rect x={x(i) - 18} y={y(d.value)} width={36} height={H - 30 - y(d.value)} fill="var(--doc-accent)" opacity={0.85} /><text x={x(i)} y={y(d.value) - 4} textAnchor="middle" fontSize="10.5" fill="currentColor">{d.value}</text><text x={x(i)} y={H - 14} textAnchor="middle" fontSize="10.5" fill="currentColor">{d.label}</text></g>))}
        {kind === "line" && (<><polyline fill="none" stroke="var(--doc-accent)" strokeWidth="2" points={b.data.map((d, i) => `${x(i)},${y(d.value)}`).join(" ")} />{b.data.map((d, i) => (<g key={i}><circle cx={x(i)} cy={y(d.value)} r="3.5" fill="var(--doc-accent)" /><text x={x(i)} y={y(d.value) - 7} textAnchor="middle" fontSize="10.5" fill="currentColor">{d.value}</text><text x={x(i)} y={H - 14} textAnchor="middle" fontSize="10.5" fill="currentColor">{d.label}</text></g>))}</>)}
        {kind === "pie" && b.data.map((d, i) => { const a0 = (acc / total) * 2 * Math.PI, a1 = ((acc += Math.max(d.value, 0)) / total) * 2 * Math.PI; const big = a1 - a0 > Math.PI ? 1 : 0; const c = [85, 85, 70];
          return <path key={i} d={`M${c[0]},${c[1]} L${c[0] + c[2] * Math.sin(a0)},${c[1] - c[2] * Math.cos(a0)} A${c[2]},${c[2]} 0 ${big} 1 ${c[0] + c[2] * Math.sin(a1)},${c[1] - c[2] * Math.cos(a1)} Z`} fill="var(--doc-accent)" opacity={1 - (i % 5) * 0.17} stroke="white" />; })}
      </svg>
      <ul className="mt-1 text-[0.78em] opacity-70">{b.data.map((d, i) => <li key={i}>{d.label}: {d.value}{b.unit ? ` ${b.unit}` : ""}</li>)}</ul>
    </figure>
  );
}

function BlockView({ b, sec, bi, p, readOnly }: { b: Block; sec: string; bi: number; p: Props; readOnly?: boolean }) {
  const { d, editing } = p; const r = d.report; const ed = editing && !readOnly; const key = `b:${sec}:${bi}`;
  const cp = { onCite: p.onCite, activeN: p.activeN, style: p.style, d };
  const claimsAttr = ("claimIds" in b ? b.claimIds : "items" in b ? b.items.flatMap((i) => i.claimIds) : "data" in b ? b.data.flatMap((x) => x.claimIds) : []).join(" ");
  const wrap = (children: React.ReactNode) => (
    <div data-claims={claimsAttr} className="group/blk relative mt-3 rounded transition-colors">
      {children}
      {ed && <button type="button" onClick={() => p.commit(removeBlock(d, sec, bi))} aria-label="Remove block" title="Remove block" className="absolute -right-1 -top-1 hidden rounded bg-white p-1 text-black/45 shadow group-hover/blk:block hover:text-red-600"><Trash2 size={13} /></button>}
    </div>
  );
  switch (b.type) {
    case "subheading": return wrap(ed ? <input aria-label="Subheading" value={b.text} onChange={(e) => p.commit(setBlock(d, sec, bi, { ...b, text: e.target.value }), key)} className="w-full border-b border-black/20 bg-transparent text-[1.08em] font-semibold outline-none" /> : <h3 className="mt-4 text-[1.08em] font-semibold">{b.text}</h3>);
    case "paragraph": case "quote": case "callout": {
      const inner = ed ? <Auto label={b.type} value={b.text} onChange={(v) => p.commit(setBlock(d, sec, bi, { ...b, text: v }), key)} /> : <>{b.text}<Cites ns={b.cites} p={{ ...cp, key: b.type !== "paragraph" }} /><Marks r={r} d={d} ids={b.claimIds} edited={b.edited} /></>;
      if (b.type === "quote") return wrap(<blockquote className="border-l-3 pl-4 italic opacity-90" style={{ borderColor: "var(--doc-accent)" }}>{inner}</blockquote>);
      if (b.type === "callout") return wrap(<div className="rounded-md border-l-4 bg-black/[0.04] p-3" style={{ borderColor: b.tone === "warning" ? "#b45309" : "var(--doc-accent)" }}>{b.tone === "warning" && <strong>Note: </strong>}{inner}</div>);
      return wrap(<p className="leading-[1.65]">{inner}</p>);
    }
    case "bullets": case "numbered": {
      if (ed) return wrap(<Auto label="List items, one per line" value={b.items.map((i) => i.text).join("\n")} onChange={(v) => p.commit(setBlock(d, sec, bi, bulletsFromText(b, v)), key)} />);
      const L = b.type === "bullets" ? "ul" : "ol";
      return wrap(<L className={`space-y-1.5 pl-6 leading-[1.6] ${b.type === "bullets" ? "list-disc" : "list-decimal"}`}>{b.items.map((i, k) => <li key={k}>{i.text}<Cites ns={i.cites} p={cp} /><Marks r={r} d={d} ids={i.claimIds} edited={i.edited} /></li>)}</L>);
    }
    case "table": {
      const hasCellCites = b.cellClaims?.some((row) => row.some((c) => c.length > 0));
      const showTableCite = !hasCellCites && b.cites.length > 0;
      return wrap(
        <div className="overflow-x-auto">
          {(b.caption || showTableCite) && (
            <p className="mb-1.5 text-[0.84em] opacity-75">
              {b.caption ?? "Source"}
              {showTableCite && <><Cites ns={b.cites} p={{ ...cp, key: true }} /><Marks r={r} d={d} ids={b.claimIds} edited={b.edited} /></>}
            </p>
          )}
          <table className="w-full border-collapse text-[0.94em]">
            <thead><tr>{b.columns.map((c, i) => <th key={i} className="border-b-2 px-2.5 py-1.5 text-left font-semibold" style={{ borderColor: "var(--doc-accent)" }}>{c}</th>)}</tr></thead>
            <tbody>{b.rows.map((row, ri) => <tr key={ri} className="odd:bg-black/[0.025]">{row.map((c, ci) => {
              const ids = b.cellClaims?.[ri]?.[ci] ?? [];
              return <td key={ci} className={`border-b border-black/10 px-2.5 py-1.5 align-top ${/^not available$/i.test(c) ? "italic opacity-50" : ""}`}>
                {ed ? <input aria-label={`Cell ${ri + 1},${ci + 1}`} value={c} onChange={(e) => p.commit(setCell(d, sec, bi, ri, ci, e.target.value), `${key}:${ri}:${ci}`)} className="w-full min-w-24 bg-transparent outline-none focus:bg-black/5" />
                  : <>{c}<Cites ns={citesOf(r, ids)} p={{ ...cp, key: true }} /><Marks r={r} d={d} ids={ids} edited={b.edited} /></>}
              </td>;
            })}</tr>)}</tbody>
          </table>
        </div>);
    }
    case "chart": return wrap(<><Chart b={b} /><span className="text-[0.8em]"><Cites ns={[...new Set(b.data.flatMap((x) => x.cites))]} p={{ ...cp, key: true }} /></span></>);
  }
}

function Section({ s, i, anchorNum, p }: { s: Report["sections"][number]; i: number; anchorNum: number; p: Props }) {
  const { d, editing, ai } = p; const hidden = d.hidden.includes(s.id); const [action, setAction] = useState("rewrite"); const [instr, setInstr] = useState(""); const [add, setAdd] = useState("paragraph");
  const busy = ai.busy === s.id; const pending = ai.pending?.secId === s.id ? ai.pending : null;
  if (hidden && !editing) return null;
  const T = TEMPLATES[p.style.template];
  return (
    <section id={`section-${anchorNum}`} data-section-id={s.id} className={`mt-9 scroll-mt-6 ${hidden ? "opacity-40" : ""}`}>
      <div className="flex items-center gap-1.5">
        {editing ? <input aria-label="Section heading" value={s.heading} onChange={(e) => p.commit(renameSection(d, s.id, e.target.value), `h:${s.id}`)} className="min-w-0 flex-1 border-b border-black/20 bg-transparent text-[1.28em] font-semibold outline-none" />
          : <h2 className={`flex-1 text-[1.32em] font-semibold ${T.headings === "caps" ? "text-[1.02em] uppercase tracking-wider" : ""} ${T.headings === "rule" ? "border-b pb-1.5" : ""}`} style={T.headings === "rule" ? { borderColor: "var(--doc-accent)" } : undefined}>
            <span className="mr-1.5 text-[0.76em] font-normal opacity-55">{`${anchorNum}. `}</span>{s.heading}</h2>}
        {editing && <>
          <button type="button" disabled={i === 0} aria-label="Move up" onClick={() => p.commit(moveSection(d, s.id, -1))} className="rounded p-1.5 text-black/45 hover:bg-black/5 hover:text-black disabled:opacity-20"><ArrowUp size={15} /></button>
          <button type="button" disabled={i === d.report.sections.length - 1} aria-label="Move down" onClick={() => p.commit(moveSection(d, s.id, 1))} className="rounded p-1.5 text-black/45 hover:bg-black/5 hover:text-black disabled:opacity-20"><ArrowDown size={15} /></button>
          <button type="button" aria-label={hidden ? "Show section" : "Hide section"} onClick={() => p.commit(toggleHidden(d, s.id))} className="rounded p-1.5 text-black/45 hover:bg-black/5 hover:text-black">{hidden ? <EyeOff size={15} /> : <Eye size={15} />}</button>
          <button type="button" aria-label="Remove section" onClick={() => { if (confirm(`Remove “${s.heading}”? You can undo this.`)) p.commit(removeSection(d, s.id)); }} className="rounded p-1.5 text-black/45 hover:bg-black/5 hover:text-red-600"><Trash2 size={15} /></button>
        </>}
      </div>
      {s.blocks.map((b, bi) => <BlockView key={bi} b={b} sec={s.id} bi={bi} p={p} />)}
      {editing && (
        <div className="mt-4 space-y-2 rounded-md border border-dashed border-black/25 p-3 text-[0.82em] opacity-95">
          <div className="flex flex-wrap items-center gap-2 text-[#1c1b17]">
            <select aria-label="Add block" value={add} onChange={(e) => setAdd(e.target.value)} className="h-8 rounded border border-black/20 bg-white px-2 text-[#1c1b17]">{["paragraph", "subheading", "bullets", "numbered", "quote"].map((t) => <option key={t} className="bg-white text-[#1c1b17]">{t}</option>)}</select>
            <button type="button" onClick={() => p.commit(addBlock(d, s.id, add as "paragraph"))} className="h-8 rounded border border-black/20 px-2.5 hover:bg-black/5">Add block</button>
            <span className="mx-1 opacity-30">|</span>
            <Sparkles size={14} />
            <select aria-label="AI action" value={action} onChange={(e) => setAction(e.target.value)} className="h-8 rounded border border-black/20 bg-white px-2 text-[#1c1b17]">{ACTIONS.map(([v, l]) => <option key={v} value={v} className="bg-white text-[#1c1b17]">{l}</option>)}</select>
            {action === "custom" && <input aria-label="Custom instruction" value={instr} maxLength={500} onChange={(e) => setInstr(e.target.value)} placeholder="Instruction" className="h-8 min-w-36 flex-1 rounded border border-black/20 bg-white px-2 text-[#1c1b17]" />}
            <button type="button" disabled={!!ai.busy || !!ai.disabledReason || (action === "custom" && !instr.trim())} title={ai.disabledReason ?? "Uses one AI request"} onClick={() => ai.run(s.id, action, instr)} className="h-8 rounded border border-black/20 px-2.5 hover:bg-black/5 disabled:opacity-40">{busy ? "Working…" : "Apply (1 AI request)"}</button>
            <button type="button" disabled={!!ai.busy || !!ai.disabledReason} title={ai.disabledReason ?? "Rebuilds this section from already-collected evidence. No new research."} onClick={() => ai.run(s.id, "regenerate")} className="h-8 rounded border border-black/20 px-2.5 hover:bg-black/5 disabled:opacity-40">Regenerate from collected evidence</button>
            {busy && <button type="button" onClick={ai.cancel} className="underline">Cancel</button>}
            {ai.canRestore(s.id) && <button type="button" onClick={() => ai.restore(s.id)} className="underline">Restore original</button>}
          </div>
          {ai.disabledReason && <p className="opacity-65">{ai.disabledReason}</p>}
        </div>
      )}
      {pending && (
        <div className="mt-4 rounded-md border-2 p-3.5" style={{ borderColor: "var(--doc-accent)" }}>
          <p className="text-[0.82em] font-medium">Proposed revision ({pending.action}) · not applied yet. Revised statements are flagged for citation re-check.</p>
          {pending.blocks.map((b, bi) => <BlockView key={bi} b={b} sec={s.id} bi={bi} p={p} readOnly />)}
          {pending.gaps.length > 0 && <p className="mt-2 text-[0.82em]"><strong>Evidence gaps:</strong> {pending.gaps.join("; ")}</p>}
          <div className="mt-2.5 flex gap-2 text-[0.82em]"><button type="button" onClick={ai.accept} className="rounded px-3 py-1 text-white" style={{ background: "var(--doc-accent)" }}>Accept</button><button type="button" onClick={ai.reject} className="rounded border border-black/30 px-3 py-1">Reject</button></div>
        </div>
      )}
    </section>
  );
}

export function ReportDocument(p: Props) {
  const { d, style, editing, retryUi } = p; const r = d.report; const T = TEMPLATES[style.template];
  const vars = { "--doc-accent": style.accent, "--doc-bg": "#ffffff", "--doc-fg": "#1c1b17", fontFamily: FONTS[style.font], fontSize: style.size === "sm" ? 15 : style.size === "lg" ? 18.5 : 16.5, background: "#fff", color: "#1c1b17" } as React.CSSProperties;
  const cp = { onCite: p.onCite, activeN: p.activeN, style, d };
  const visible = r.sections.filter((s) => !d.hidden.includes(s.id));
  const retrieved = r.sources.filter((s) => s.completeness !== "search_snippet_only").length;
  const evidenceOnly = isEvidenceOnlyReport(r);
  const aiBudget = BUDGETS[r.depth]?.aiAttempts ?? 3;
  const appearance = resolveReportAppearance(style);
  const tocEntries = buildTocEntries(d, defaultExportOptions(style));
  const unattributedCaveats = materialUncertaintyNotes(r, appearance);
  const diagLines = appearance.includeAiDiagnostics ? formatAiDiagnosticsLines(r) : [];
  let visibleCounter = 0;
  return (
    <article id="report-doc" style={vars} className="mx-auto max-w-[50rem] rounded-md px-6 py-10 shadow-xl shadow-black/20 ring-1 ring-black/10 sm:px-11 sm:py-12">
      {editing ? <input aria-label="Report title" value={r.title} onChange={(e) => p.commit(setTitle(d, e.target.value), "title")} className="w-full border-b border-black/20 bg-transparent text-[2.1em] font-semibold leading-tight outline-none" />
        : <h1 className={`text-[2.1em] font-semibold leading-[1.14] tracking-tight ${T.headings === "caps" ? "uppercase tracking-wide text-[1.65em]" : ""}`}>{r.title}</h1>}
      <p className="mt-2.5 text-[0.84em] opacity-65">{r.modeLabel} · prepared {formatReportDate(r.researchDate)} · {r.websites.join(", ")} · {r.depth} depth</p>
      {r.status === "partial" && (
        <div className="mt-4 space-y-2.5 rounded-md border-l-4 border-amber-600 bg-amber-50 p-4 text-[0.88em] text-[#3b2506]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-2 font-semibold">
              <span className="rounded bg-amber-600/15 px-2 py-0.5 font-mono text-[0.76em] uppercase tracking-wider text-amber-900">
                {evidenceOnly ? "Evidence Saved" : "Partial Report"}
              </span>
              <span>Research collected. Analysis incomplete.</span>
            </span>
          </div>
          <p className="leading-relaxed">
            {evidenceOnly
              ? `Your ${r.sources.length} sources have been saved. Retry analysis without collecting them again.`
              : `Your ${r.sources.length} sources have been saved, but some report sections could not be completed. Retry analysis without collecting them again.`}
          </p>
          {retryUi && (
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-amber-900/15 pt-2.5">
              <span className="font-mono text-[0.8em] opacity-85">
                {r.sources.length} saved sources reused · up to {aiBudget} AI attempts · 0 new fetches or searches
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={retryUi.running || !!retryUi.disabledReason}
                  title={retryUi.disabledReason ?? `Synthesize report from ${r.sources.length} saved sources (up to ${aiBudget} AI attempts, 0 new scraping)`}
                  onClick={retryUi.onRetry}
                  className="inline-flex items-center gap-1.5 rounded bg-amber-800 px-3 py-1.5 text-[0.86em] font-semibold text-white transition-colors hover:bg-amber-900 disabled:opacity-45"
                >
                  {retryUi.running ? <Loader2 size={14} className="animate-spin" /> : <RotateCw size={14} />}
                  <span>{retryUi.running ? (retryUi.stageLabel || "Retrying AI Analysis…") : "Retry AI Analysis"}</span>
                </button>
                {retryUi.running && (
                  <button type="button" onClick={retryUi.onCancel} className="rounded border border-amber-900/30 px-2.5 py-1 text-[0.82em] hover:bg-amber-900/10">
                    Cancel
                  </button>
                )}
              </div>
            </div>
          )}
          {retryUi?.disabledReason && <p className="text-[0.8em] opacity-75">{retryUi.disabledReason}</p>}
          {(r.lastError || r.partialReason || r.usage.aiAttempts.length > 0) && (
            <details className="rounded border border-amber-900/15 bg-amber-900/[0.04] px-3 py-2 text-[0.82em]">
              <summary className="cursor-pointer select-none font-medium text-amber-950/85">
                Technical details
                {r.lastError?.code ? ` (${r.lastError.code})` : ""}
                {r.usage.aiAttempts.length > 0 ? ` · ${r.usage.aiAttempts.length} attempt${r.usage.aiAttempts.length === 1 ? "" : "s"}` : ""}
              </summary>
              <div className="mt-2 space-y-1.5 font-mono text-[0.92em] opacity-90">
                {r.lastError && (
                  <p className="break-words">
                    Code: {r.lastError.code}
                    {r.lastError.provider ? ` · provider=${r.lastError.provider}` : ""}
                    {r.lastError.model ? ` · model=${r.lastError.model}` : ""}
                    {r.lastError.status ? ` · HTTP ${r.lastError.status}` : ""}
                    {r.lastError.providerCode ? ` (${r.lastError.providerCode})` : ""}
                    {r.lastError.invalidField ? ` · field=${r.lastError.invalidField}` : ""}
                    {r.lastError.attempt ? ` · attempt #${r.lastError.attempt}` : ""}
                  </p>
                )}
                {r.lastError?.message && <p className="break-words">Detail: {r.lastError.message}</p>}
                {r.partialReason && r.partialReason !== r.lastError?.message && (
                  <p className="break-words">Reason: {r.partialReason}</p>
                )}
                {r.usage.aiAttempts.length > 0 && (
                  <ul className="list-disc space-y-0.5 pl-4">
                    {r.usage.aiAttempts.slice(-6).map((a, idx) => (
                      <li key={idx} className="break-words">
                        Attempt #{a.attempt}: {a.provider}/{a.model} — {a.ok ? "OK" : a.code ?? "FAILED"}
                        {a.status ? ` (HTTP ${a.status})` : ""}
                        {typeof a.latencyMs === "number" ? ` · ${a.latencyMs}ms` : ""}
                        {!a.ok && a.message ? ` — ${a.message}` : ""}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </details>
          )}
        </div>
      )}
      {style.showToc && visible.length > 1 && (
        <nav aria-label="Table of contents" className="mt-6 rounded-md bg-black/[0.025] p-3.5 text-[0.88em]"><p className="font-semibold">Contents</p>
          <ol className="mt-1.5 grid gap-x-6 gap-y-1 pl-5 list-decimal sm:grid-cols-2">{tocEntries.map((entry) => <li key={entry.id}><a href={`#${entry.id}`} className="hover:underline" style={{ color: "var(--doc-accent)" }}>{entry.label}</a></li>)}</ol></nav>)}
      {style.showSummary && (r.executiveSummary.text || editing) && (
        <section id="sec-summary" className="mt-8 scroll-mt-6"><h2 className="text-[1.3em] font-semibold">Executive summary</h2>
          {editing ? <Auto label="Executive summary" value={r.executiveSummary.text} onChange={(v) => p.commit(setSummary(d, v), "summary")} />
            : <p className="mt-2 leading-[1.65]" data-claims={r.executiveSummary.claimIds.join(" ")}>{r.executiveSummary.text}<Cites ns={r.executiveSummary.cites} p={{ ...cp, key: true }} /><Marks r={r} d={d} ids={r.executiveSummary.claimIds} edited={(r.executiveSummary as { edited?: boolean }).edited} /></p>}</section>)}
      {r.keyFindings.length > 0 && (
        <section className="mt-8"><h2 className="text-[1.3em] font-semibold">Key findings</h2>
          <ul className="mt-2 list-disc space-y-1.5 pl-6 leading-[1.6]">{r.keyFindings.map((k) => <li key={k.id} data-claims={k.claimIds.join(" ")}>
            {editing ? <Auto label="Key finding" rows={2} value={k.text} onChange={(v) => p.commit(setFinding(d, k.id, v), `kf:${k.id}`)} /> : <>{k.text}<Cites ns={k.cites} p={{ ...cp, key: true }} /><Marks r={r} d={d} ids={k.claimIds} edited={(k as { edited?: boolean }).edited} /></>}</li>)}</ul></section>)}
      {r.sections.map((s, i) => {
        const isHid = d.hidden.includes(s.id);
        const anchorNum = !isHid ? ++visibleCounter : i + 1;
        return <Section key={s.id} s={s} i={i} anchorNum={anchorNum} p={p} />;
      })}
      {unattributedCaveats.length > 0 && (
        <div className="mt-8 space-y-1.5 rounded-md border-l-4 border-amber-600 bg-amber-50/85 px-4 py-3 text-[0.88em] text-[#3b2506]">
          {unattributedCaveats.map((note, idx) => (
            <p key={idx} className="leading-relaxed">
              <strong>Evidence note: </strong>
              {note}
            </p>
          ))}
        </div>
      )}
      {appearance.includeConflictingInformation && r.conflicts.length > 0 && (
        <section id="sec-conflicts" className="mt-9 scroll-mt-6"><h2 className="text-[1.3em] font-semibold">Conflicting information</h2>
          {r.conflicts.map((c) => <div key={c.id} className="mt-2.5"><p className="font-medium">{c.topic}</p>
            <ul className="mt-1 list-disc space-y-1 pl-6">{c.values.map((v, k) => <li key={k}>{v.value}<Cites ns={[r.sources.find((s) => s.id === v.sourceId)?.n ?? 0].filter(Boolean)} p={{ ...cp, key: true }} /> <span className="opacity-60">({v.date ? `published ${formatReportDate(v.date)}` : `accessed ${formatReportDate(v.accessDate)}`})</span></li>)}</ul>
            <p className="mt-1 text-[0.84em] opacity-70">{c.note}</p></div>)}</section>)}
      {appearance.includeMissingInformation && r.missingInformation.length > 0 && (
        <section id="sec-missing" className="mt-9 scroll-mt-6"><h2 className="text-[1.3em] font-semibold">Missing information</h2><ul className="mt-1.5 list-disc space-y-1 pl-6">{r.missingInformation.map((m, i) => <li key={i}>{m}</li>)}</ul></section>)}
      {appearance.includeResearchLimitations && r.limitations.length > 0 && (
        <section id="sec-limitations" className="mt-9 scroll-mt-6"><h2 className="text-[1.3em] font-semibold">Research limitations</h2><ul className="mt-1.5 list-disc space-y-1 pl-6">{r.limitations.map((m, i) => <li key={i}>{m}</li>)}</ul></section>)}
      {appearance.includeMethodology && r.methodology.length > 0 && (
        <section id="sec-methodology" className="mt-9 scroll-mt-6"><h2 className="text-[1.3em] font-semibold">Research methodology &amp; transparency</h2>
          <ul className="mt-2 list-disc space-y-1 pl-6 text-[0.9em]">{r.methodology.map((m, i) => <li key={i}>{m}</li>)}</ul>
          <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-5 gap-y-1 text-[0.86em]">
            <dt className="opacity-60">Websites</dt><dd>{r.websites.join(", ")}</dd>
            <dt className="opacity-60">Research date</dt><dd>{formatReportDate(r.researchDate)}</dd>
            <dt className="opacity-60">Analysis status</dt><dd>{evidenceOnly ? "Evidence-only partial (AI synthesis pending)" : r.status === "partial" ? "Partial analysis" : "Complete"}</dd>
            <dt className="opacity-60">Sources collected</dt><dd>{r.sources.length} ({retrieved} read in full or part, {r.sources.length - retrieved} search snippets only)</dd>
            <dt className="opacity-60">Evidence labels</dt><dd>{(["SUPPORTED", "CORROBORATED", "SOURCE_REPORTED", "CONFLICTING", "INFERENCE", "UNVERIFIED"] as const).map((k) => `${STATUS_LABEL[k]} ${r.claims.filter((c) => c.status === k).length}`).join(" · ")}{r.claims.some((c) => c.userEdited) ? ` · User edited ${r.claims.filter((c) => c.userEdited).length}` : ""}</dd>
          </dl>
          <p className="mt-1.5 text-[0.78em] opacity-65">Labels describe how evidence was found; they are not confidence scores. Incomplete research is not presented as comprehensive.</p></section>)}
      {appearance.includeAiDiagnostics && diagLines.length > 0 && (
        <section id="sec-diagnostics" className="mt-9 scroll-mt-6"><h2 className="text-[1.3em] font-semibold">AI generation diagnostics</h2>
          <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-5 gap-y-1 text-[0.86em]">
            {diagLines.map((row) => (
              <Fragment key={row.label}>
                <dt className="opacity-60">{row.label}</dt>
                <dd className="font-mono text-[0.92em]">{row.value}</dd>
              </Fragment>
            ))}
          </dl>
        </section>)}
      {style.showSources && r.sources.length > 0 && (
        <section id="sec-sources" className="mt-9 scroll-mt-6"><h2 className="text-[1.3em] font-semibold">Sources</h2>
          <ol className="mt-2 space-y-1.5 text-[0.88em]">{r.sources.map((s) => {
            const href = safeHref(s.url);
            const cleanTitle = formatSourceTitle(s);
            return <li key={s.id} id={`source-${s.n}`} className={d.excluded.includes(s.id) ? "line-through opacity-50" : ""}><button type="button" onClick={() => p.onCite(s.n)} className="mr-1.5 font-semibold" style={{ color: "var(--doc-accent)" }}>{`[${s.n}]`}</button>{" "}{href ? <a href={href} target="_blank" rel="noopener noreferrer nofollow" className="font-medium hover:underline" style={{ color: "var(--doc-accent)" }}>{cleanTitle}</a> : <span className="font-medium">{cleanTitle}</span>}{" — "}<span className="opacity-70">{s.domain}</span>{s.publishedDate ? `, published ${formatReportDate(s.publishedDate)}` : ""}, accessed {formatReportDate(s.accessDate)}{s.completeness === "search_snippet_only" ? " (search snippet only)" : ""}</li>;
          })}</ol></section>)}
    </article>
  );
}
