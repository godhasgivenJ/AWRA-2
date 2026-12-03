"use client";
import { ArrowDown, ArrowUp, Eye, EyeOff, Sparkles, Trash2 } from "lucide-react";
import { useState } from "react";
import { bulletsFromText, addBlock, citesOf, flagsFor, FONTS, removeBlock, removeSection, moveSection, renameSection, setBlock, setCell, setFinding, setSummary, setTitle, STATUS_LABEL, STATUS_MARK, TEMPLATES, toggleHidden, worstStatus, type DocData, type DocStyle } from "@/lib/awra/doc";
import type { Block, Report } from "@/lib/awra/schema";

export type AiUi = {
  busy: string | null; disabledReason: string | null;
  pending: { secId: string; blocks: Block[]; gaps: string[]; action: string } | null;
  run: (secId: string, action: string, instruction?: string) => void; cancel: () => void;
  accept: () => void; reject: () => void; restore: (secId: string) => void; canRestore: (secId: string) => boolean;
};
type Props = { d: DocData; style: DocStyle; editing: boolean; activeN: number | null; onCite: (n: number) => void; commit: (n: DocData, key?: string) => void; ai: AiUi };

const ACTIONS: [string, string][] = [["rewrite", "Rewrite"], ["shorten", "Shorten"], ["expand", "Expand"], ["simplify", "Simplify"], ["professional", "Make professional"], ["clarity", "Improve clarity"], ["bullets", "Convert to bullets"], ["paragraphs", "Convert to paragraphs"], ["custom", "Custom instruction…"]];

function Cites({ ns, p }: { ns: number[]; p: Pick<Props, "onCite" | "activeN" | "style" | "d"> & { key?: boolean } }) {
  const show = p.style.citation === "full" || (p.style.citation === "key" && p.key);
  if (!show || !ns.length) return null;
  return <>{ns.map((n) => {
    const src = p.d.report.sources.find((s) => s.n === n);
    return <button key={n} onClick={() => p.onCite(n)} aria-label={`Source ${n}`} title={src?.title}
      className={`mx-px align-super text-[0.68em] font-medium hover:underline ${src && p.d.excluded.includes(src.id) ? "line-through opacity-50" : ""} ${p.activeN === n ? "rounded bg-[color-mix(in_srgb,var(--doc-accent)_18%,transparent)]" : ""}`}
      style={{ color: "var(--doc-accent)" }}>[{n}]</button>;
  })}</>;
}

function Marks({ r, d, ids, edited }: { r: Report; d: DocData; ids: string[]; edited?: boolean }) {
  const f = flagsFor(r, d.excluded, ids, edited); const st = worstStatus(r, ids); const userEdited = ids.some((id) => r.claims.find((c) => c.id === id)?.userEdited);
  if (!ids.length) return null;
  return (
    <span className="ml-1 select-none whitespace-nowrap text-[0.7em] opacity-60">
      {st && <span title={STATUS_LABEL[st]}>{STATUS_MARK[st]}</span>}
      {userEdited && <span title={STATUS_LABEL.USER_EDITED} className="ml-0.5">{STATUS_MARK.USER_EDITED}</span>}
      {f.edited && <span title="Edited: cited sources may no longer support this text" className="ml-0.5">· edited, recheck citations</span>}
      {f.excludedAll && <span className="ml-0.5 text-red-600">· all sources excluded: unsupported</span>}
      {f.excludedSome && <span className="ml-0.5">· some sources excluded</span>}
    </span>
  );
}

const Auto = ({ value, onChange, rows, label }: { value: string; onChange: (v: string) => void; rows?: number; label: string }) => (
  <textarea aria-label={label} value={value} rows={rows ?? Math.max(2, value.split("\n").length + Math.floor(value.length / 90))} onChange={(e) => onChange(e.target.value)}
    className="w-full resize-y rounded border border-black/20 bg-transparent p-1.5 leading-relaxed outline-none focus:border-[color:var(--doc-accent)]" />
);

function Chart({ b }: { b: Extract<Block, { type: "chart" }> }) {
  const max = Math.max(...b.data.map((x) => x.value), 1); const W = 480, H = 170, pad = 28; const n = b.data.length; const kind = b.kind ?? "bar";
  const x = (i: number) => pad + (i + 0.5) * ((W - pad * 2) / n); const y = (v: number) => H - 30 - (v / max) * (H - 60);
  const total = b.data.reduce((s, d) => s + Math.max(d.value, 0), 0) || 1; let acc = 0;
  return (
    <figure className="my-3">
      <figcaption className="mb-1 text-[0.8em] font-medium">{b.title}{b.unit ? <span className="font-normal opacity-60"> · {b.unit}</span> : null}</figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={b.title} className="w-full max-w-md">
        {kind === "bar" && b.data.map((d, i) => (<g key={i}><rect x={x(i) - 18} y={y(d.value)} width={36} height={H - 30 - y(d.value)} fill="var(--doc-accent)" opacity={0.85} /><text x={x(i)} y={y(d.value) - 4} textAnchor="middle" fontSize="10" fill="currentColor">{d.value}</text><text x={x(i)} y={H - 14} textAnchor="middle" fontSize="10" fill="currentColor">{d.label}</text></g>))}
        {kind === "line" && (<><polyline fill="none" stroke="var(--doc-accent)" strokeWidth="2" points={b.data.map((d, i) => `${x(i)},${y(d.value)}`).join(" ")} />{b.data.map((d, i) => (<g key={i}><circle cx={x(i)} cy={y(d.value)} r="3" fill="var(--doc-accent)" /><text x={x(i)} y={y(d.value) - 7} textAnchor="middle" fontSize="10" fill="currentColor">{d.value}</text><text x={x(i)} y={H - 14} textAnchor="middle" fontSize="10" fill="currentColor">{d.label}</text></g>))}</>)}
        {kind === "pie" && b.data.map((d, i) => { const a0 = (acc / total) * 2 * Math.PI, a1 = ((acc += Math.max(d.value, 0)) / total) * 2 * Math.PI; const big = a1 - a0 > Math.PI ? 1 : 0; const c = [85, 85, 70];
          return <path key={i} d={`M${c[0]},${c[1]} L${c[0] + c[2] * Math.sin(a0)},${c[1] - c[2] * Math.cos(a0)} A${c[2]},${c[2]} 0 ${big} 1 ${c[0] + c[2] * Math.sin(a1)},${c[1] - c[2] * Math.cos(a1)} Z`} fill="var(--doc-accent)" opacity={1 - (i % 5) * 0.17} stroke="white" />; })}
      </svg>
      <ul className="mt-1 text-[0.75em] opacity-70">{b.data.map((d, i) => <li key={i}>{d.label}: {d.value}{b.unit ? ` ${b.unit}` : ""}</li>)}</ul>
    </figure>
  );
}

function BlockView({ b, sec, bi, p, readOnly }: { b: Block; sec: string; bi: number; p: Props; readOnly?: boolean }) {
  const { d, editing } = p; const r = d.report; const ed = editing && !readOnly; const key = `b:${sec}:${bi}`;
  const cp = { onCite: p.onCite, activeN: p.activeN, style: p.style, d };
  const claimsAttr = ("claimIds" in b ? b.claimIds : "items" in b ? b.items.flatMap((i) => i.claimIds) : "data" in b ? b.data.flatMap((x) => x.claimIds) : []).join(" ");
  const wrap = (children: React.ReactNode) => (
    <div data-claims={claimsAttr} className="group/blk relative mt-2 rounded transition-colors">
      {children}
      {ed && <button onClick={() => p.commit(removeBlock(d, sec, bi))} aria-label="Remove block" title="Remove block" className="absolute -right-1 -top-1 hidden rounded bg-white p-0.5 text-black/40 shadow group-hover/blk:block hover:text-red-600"><Trash2 size={11} /></button>}
    </div>
  );
  switch (b.type) {
    case "subheading": return wrap(ed ? <input aria-label="Subheading" value={b.text} onChange={(e) => p.commit(setBlock(d, sec, bi, { ...b, text: e.target.value }), key)} className="w-full border-b border-black/20 bg-transparent font-semibold outline-none" /> : <h3 className="mt-3 font-semibold">{b.text}</h3>);
    case "paragraph": case "quote": case "callout": {
      const inner = ed ? <Auto label={b.type} value={b.text} onChange={(v) => p.commit(setBlock(d, sec, bi, { ...b, text: v }), key)} /> : <>{b.text}<Cites ns={b.cites} p={{ ...cp, key: b.type !== "paragraph" }} /><Marks r={r} d={d} ids={b.claimIds} edited={b.edited} /></>;
      if (b.type === "quote") return wrap(<blockquote className="border-l-2 pl-3 italic opacity-90" style={{ borderColor: "var(--doc-accent)" }}>{inner}</blockquote>);
      if (b.type === "callout") return wrap(<div className="rounded border-l-4 bg-black/[0.04] p-2.5" style={{ borderColor: b.tone === "warning" ? "#b45309" : "var(--doc-accent)" }}>{b.tone === "warning" && <strong>Note: </strong>}{inner}</div>);
      return wrap(<p className="leading-relaxed">{inner}</p>);
    }
    case "bullets": case "numbered": {
      if (ed) return wrap(<Auto label="List items, one per line" value={b.items.map((i) => i.text).join("\n")} onChange={(v) => p.commit(setBlock(d, sec, bi, bulletsFromText(b, v)), key)} />);
      const L = b.type === "bullets" ? "ul" : "ol";
      return wrap(<L className={`space-y-1 pl-5 ${b.type === "bullets" ? "list-disc" : "list-decimal"}`}>{b.items.map((i, k) => <li key={k}>{i.text}<Cites ns={i.cites} p={cp} /><Marks r={r} d={d} ids={i.claimIds} edited={i.edited} /></li>)}</L>);
    }
    case "table": {
      const hasCellCites = b.cellClaims?.some((row) => row.some((c) => c.length > 0));
      const showTableCite = !hasCellCites && b.cites.length > 0;
      return wrap(
        <div className="overflow-x-auto">
          {(b.caption || showTableCite) && (
            <p className="mb-1 text-[0.8em] opacity-70">
              {b.caption ?? "Source"}
              {showTableCite && <><Cites ns={b.cites} p={{ ...cp, key: true }} /><Marks r={r} d={d} ids={b.claimIds} edited={b.edited} /></>}
            </p>
          )}
          <table className="w-full border-collapse text-[0.9em]">
            <thead><tr>{b.columns.map((c, i) => <th key={i} className="border-b-2 px-2 py-1 text-left font-semibold" style={{ borderColor: "var(--doc-accent)" }}>{c}</th>)}</tr></thead>
            <tbody>{b.rows.map((row, ri) => <tr key={ri} className="odd:bg-black/[0.025]">{row.map((c, ci) => {
              const ids = b.cellClaims?.[ri]?.[ci] ?? [];
              return <td key={ci} className={`border-b border-black/10 px-2 py-1 align-top ${/^not available$/i.test(c) ? "italic opacity-50" : ""}`}>
                {ed ? <input aria-label={`Cell ${ri + 1},${ci + 1}`} value={c} onChange={(e) => p.commit(setCell(d, sec, bi, ri, ci, e.target.value), `${key}:${ri}:${ci}`)} className="w-full min-w-24 bg-transparent outline-none focus:bg-black/5" />
                  : <>{c}<Cites ns={citesOf(r, ids)} p={{ ...cp, key: true }} /><Marks r={r} d={d} ids={ids} edited={b.edited} /></>}
              </td>;
            })}</tr>)}</tbody>
          </table>
        </div>);
    }
    case "chart": return wrap(<><Chart b={b} /><span className="text-[0.75em]"><Cites ns={[...new Set(b.data.flatMap((x) => x.cites))]} p={{ ...cp, key: true }} /></span></>);
  }
}

function Section({ s, i, p }: { s: Report["sections"][number]; i: number; p: Props }) {
  const { d, editing, ai } = p; const hidden = d.hidden.includes(s.id); const [action, setAction] = useState("rewrite"); const [instr, setInstr] = useState(""); const [add, setAdd] = useState("paragraph");
  const busy = ai.busy === s.id; const pending = ai.pending?.secId === s.id ? ai.pending : null;
  if (hidden && !editing) return null;
  const T = TEMPLATES[p.style.template];
  return (
    <section id={`sec-${s.id}`} className={`mt-8 scroll-mt-4 ${hidden ? "opacity-40" : ""}`}>
      <div className="flex items-center gap-1">
        {editing ? <input aria-label="Section heading" value={s.heading} onChange={(e) => p.commit(renameSection(d, s.id, e.target.value), `h:${s.id}`)} className="min-w-0 flex-1 border-b border-black/20 bg-transparent text-[1.15em] font-semibold outline-none" />
          : <h2 className={`flex-1 text-[1.2em] font-semibold ${T.headings === "caps" ? "text-[0.95em] uppercase tracking-wider" : ""} ${T.headings === "rule" ? "border-b pb-1" : ""}`} style={T.headings === "rule" ? { borderColor: "var(--doc-accent)" } : undefined}>
            <span className="mr-2 text-[0.7em] font-normal opacity-50">{i + 1}</span>{s.heading}</h2>}
        {editing && <>
          <button type="button" disabled={i === 0} aria-label="Move up" onClick={() => p.commit(moveSection(d, s.id, -1))} className="p-1 text-black/40 hover:text-black disabled:opacity-20"><ArrowUp size={13} /></button>
          <button type="button" disabled={i === d.report.sections.length - 1} aria-label="Move down" onClick={() => p.commit(moveSection(d, s.id, 1))} className="p-1 text-black/40 hover:text-black disabled:opacity-20"><ArrowDown size={13} /></button>
          <button type="button" aria-label={hidden ? "Show section" : "Hide section"} onClick={() => p.commit(toggleHidden(d, s.id))} className="p-1 text-black/40 hover:text-black">{hidden ? <EyeOff size={13} /> : <Eye size={13} />}</button>
          <button type="button" aria-label="Remove section" onClick={() => { if (confirm(`Remove “${s.heading}”? You can undo this.`)) p.commit(removeSection(d, s.id)); }} className="p-1 text-black/40 hover:text-red-600"><Trash2 size={13} /></button>
        </>}
      </div>
      {s.blocks.map((b, bi) => <BlockView key={bi} b={b} sec={s.id} bi={bi} p={p} />)}
      {editing && (
        <div className="mt-3 space-y-1.5 rounded border border-dashed border-black/20 p-2 text-[0.75em] opacity-90">
          <div className="flex flex-wrap items-center gap-1.5 text-[#1c1b17]">
            <select aria-label="Add block" value={add} onChange={(e) => setAdd(e.target.value)} className="rounded border border-black/20 bg-white px-1 py-0.5 text-[#1c1b17]">{["paragraph", "subheading", "bullets", "numbered", "quote"].map((t) => <option key={t} className="bg-white text-[#1c1b17]">{t}</option>)}</select>
            <button onClick={() => p.commit(addBlock(d, s.id, add as "paragraph"))} className="rounded border border-black/20 px-1.5 py-0.5 hover:bg-black/5">Add block</button>
            <span className="mx-1 opacity-30">|</span>
            <Sparkles size={11} />
            <select aria-label="AI action" value={action} onChange={(e) => setAction(e.target.value)} className="rounded border border-black/20 bg-white px-1 py-0.5 text-[#1c1b17]">{ACTIONS.map(([v, l]) => <option key={v} value={v} className="bg-white text-[#1c1b17]">{l}</option>)}</select>
            {action === "custom" && <input aria-label="Custom instruction" value={instr} maxLength={500} onChange={(e) => setInstr(e.target.value)} placeholder="Instruction" className="min-w-32 flex-1 rounded border border-black/20 bg-white px-1 py-0.5 text-[#1c1b17]" />}
            <button disabled={!!ai.busy || !!ai.disabledReason || (action === "custom" && !instr.trim())} title={ai.disabledReason ?? "Uses one AI request"} onClick={() => ai.run(s.id, action, instr)} className="rounded border border-black/20 px-1.5 py-0.5 hover:bg-black/5 disabled:opacity-40">{busy ? "Working…" : "Apply (1 AI request)"}</button>
            <button disabled={!!ai.busy || !!ai.disabledReason} title={ai.disabledReason ?? "Rebuilds this section from already-collected evidence. No new research."} onClick={() => ai.run(s.id, "regenerate")} className="rounded border border-black/20 px-1.5 py-0.5 hover:bg-black/5 disabled:opacity-40">Regenerate from collected evidence</button>
            {busy && <button onClick={ai.cancel} className="underline">Cancel</button>}
            {ai.canRestore(s.id) && <button onClick={() => ai.restore(s.id)} className="underline">Restore original</button>}
          </div>
          {ai.disabledReason && <p className="opacity-60">{ai.disabledReason}</p>}
        </div>
      )}
      {pending && (
        <div className="mt-3 rounded border-2 p-3" style={{ borderColor: "var(--doc-accent)" }}>
          <p className="text-[0.75em] font-medium">Proposed revision ({pending.action}) · not applied yet. Revised statements are flagged for citation re-check.</p>
          {pending.blocks.map((b, bi) => <BlockView key={bi} b={b} sec={s.id} bi={bi} p={p} readOnly />)}
          {pending.gaps.length > 0 && <p className="mt-2 text-[0.75em]"><strong>Evidence gaps:</strong> {pending.gaps.join("; ")}</p>}
          <div className="mt-2 flex gap-2 text-[0.75em]"><button onClick={ai.accept} className="rounded px-2 py-0.5 text-white" style={{ background: "var(--doc-accent)" }}>Accept</button><button onClick={ai.reject} className="rounded border border-black/30 px-2 py-0.5">Reject</button></div>
        </div>
      )}
    </section>
  );
}

export function ReportDocument(p: Props) {
  const { d, style, editing } = p; const r = d.report; const T = TEMPLATES[style.template];
  const vars = { "--doc-accent": style.accent, "--doc-bg": "#ffffff", "--doc-fg": "#1c1b17", fontFamily: FONTS[style.font], fontSize: style.size === "sm" ? 14 : style.size === "lg" ? 17 : 15.5, background: "#fff", color: "#1c1b17" } as React.CSSProperties;
  const cp = { onCite: p.onCite, activeN: p.activeN, style, d };
  const visible = r.sections.filter((s) => !d.hidden.includes(s.id));
  const retrieved = r.sources.filter((s) => s.completeness !== "search_snippet_only").length;
  return (
    <article id="report-doc" style={vars} className="mx-auto max-w-[44rem] rounded-sm px-8 py-10 shadow-sm ring-1 ring-black/10">
      {editing ? <input aria-label="Report title" value={r.title} onChange={(e) => p.commit(setTitle(d, e.target.value), "title")} className={`w-full border-b border-black/20 bg-transparent text-[1.9em] font-semibold leading-tight outline-none`} />
        : <h1 className={`text-[1.9em] font-semibold leading-tight tracking-tight ${T.headings === "caps" ? "uppercase tracking-wide text-[1.5em]" : ""}`}>{r.title}</h1>}
      <p className="mt-2 text-[0.8em] opacity-60">{r.modeLabel} · prepared {r.researchDate.slice(0, 10)} · {r.websites.join(", ")} · {r.depth} depth</p>
      {r.status === "partial" && <p className="mt-3 rounded border-l-4 border-amber-600 bg-amber-50 p-2 text-[0.85em]"><strong>Partial report.</strong> {r.partialReason}. This report is not comprehensive.</p>}
      {style.showToc && visible.length > 0 && (
        <nav aria-label="Table of contents" className="mt-5 text-[0.85em]"><p className="font-semibold">Contents</p>
          <ol className="mt-1 list-decimal space-y-0.5 pl-5">{visible.map((s) => <li key={s.id}><a href={`#sec-${s.id}`} className="hover:underline" style={{ color: "var(--doc-accent)" }}>{s.heading}</a></li>)}</ol></nav>)}
      {style.showSummary && (r.executiveSummary.text || editing) && (
        <section id="sec-summary" className="mt-7 scroll-mt-4"><h2 className="text-[1.2em] font-semibold">Executive summary</h2>
          {editing ? <Auto label="Executive summary" value={r.executiveSummary.text} onChange={(v) => p.commit(setSummary(d, v), "summary")} />
            : <p className="mt-1 leading-relaxed" data-claims={r.executiveSummary.claimIds.join(" ")}>{r.executiveSummary.text}<Cites ns={r.executiveSummary.cites} p={{ ...cp, key: true }} /><Marks r={r} d={d} ids={r.executiveSummary.claimIds} edited={(r.executiveSummary as { edited?: boolean }).edited} /></p>}</section>)}
      {r.keyFindings.length > 0 && (
        <section className="mt-7"><h2 className="text-[1.2em] font-semibold">Key findings</h2>
          <ul className="mt-1 list-disc space-y-1 pl-5">{r.keyFindings.map((k) => <li key={k.id} data-claims={k.claimIds.join(" ")}>
            {editing ? <Auto label="Key finding" rows={2} value={k.text} onChange={(v) => p.commit(setFinding(d, k.id, v), `kf:${k.id}`)} /> : <>{k.text}<Cites ns={k.cites} p={{ ...cp, key: true }} /><Marks r={r} d={d} ids={k.claimIds} edited={(k as { edited?: boolean }).edited} /></>}</li>)}</ul></section>)}
      {r.sections.map((s, i) => <Section key={s.id} s={s} i={i} p={p} />)}
      {r.conflicts.length > 0 && (
        <section className="mt-8"><h2 className="text-[1.2em] font-semibold">Conflicting information</h2>
          {r.conflicts.map((c) => <div key={c.id} className="mt-2"><p className="font-medium">{c.topic}</p>
            <ul className="list-disc pl-5">{c.values.map((v, k) => <li key={k}>{v.value}<Cites ns={[r.sources.find((s) => s.id === v.sourceId)?.n ?? 0].filter(Boolean)} p={{ ...cp, key: true }} /> <span className="opacity-60">({v.date ? `published ${v.date.slice(0, 10)}` : `accessed ${v.accessDate.slice(0, 10)}`})</span></li>)}</ul>
            <p className="text-[0.8em] opacity-70">{c.note}</p></div>)}</section>)}
      {r.missingInformation.length > 0 && <section className="mt-8"><h2 className="text-[1.2em] font-semibold">Missing information</h2><ul className="mt-1 list-disc pl-5">{r.missingInformation.map((m, i) => <li key={i}>{m}</li>)}</ul></section>}
      <section id="sec-limitations" className="mt-8 scroll-mt-4"><h2 className="text-[1.2em] font-semibold">Research limitations</h2><ul className="mt-1 list-disc space-y-0.5 pl-5">{r.limitations.map((m, i) => <li key={i}>{m}</li>)}</ul></section>
      <section id="sec-transparency" className="mt-8 scroll-mt-4"><h2 className="text-[1.2em] font-semibold">Research transparency</h2>
        <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-4 gap-y-0.5 text-[0.85em]">
          <dt className="opacity-60">Websites</dt><dd>{r.websites.join(", ")}</dd>
          <dt className="opacity-60">Research date</dt><dd>{r.researchDate.slice(0, 10)}</dd>
          <dt className="opacity-60">Sources collected</dt><dd>{r.sources.length} ({retrieved} read in full or part, {r.sources.length - retrieved} search snippets only)</dd>
          <dt className="opacity-60">Pages retrieved</dt><dd>{r.usage.pagesRetrieved} of {r.usage.used.page ?? 0} attempted</dd>
          <dt className="opacity-60">Provider usage</dt><dd>{r.usage.used.search ?? 0} searches · {r.usage.used.ai ?? 0} AI attempts{r.usage.aiAttempts.length ? ` (${r.usage.aiAttempts.map((a) => a.provider + (a.ok ? "" : " failed")).join(", ")})` : ""} · tokens: {r.usage.reportedTokens || "not reported"}</dd>
          <dt className="opacity-60">Evidence labels</dt><dd>{(["SUPPORTED", "CORROBORATED", "SOURCE_REPORTED", "CONFLICTING", "INFERENCE", "UNVERIFIED"] as const).map((k) => `${STATUS_LABEL[k]} ${r.claims.filter((c) => c.status === k).length}`).join(" · ")}{r.claims.some((c) => c.userEdited) ? ` · User edited ${r.claims.filter((c) => c.userEdited).length}` : ""}</dd>
        </dl>
        <p className="mt-1 text-[0.75em] opacity-60">Labels describe how evidence was found; they are not confidence scores. Incomplete research is not presented as comprehensive.</p></section>
      {style.showSources && (
        <section id="sec-sources" className="mt-8 scroll-mt-4"><h2 className="text-[1.2em] font-semibold">Sources</h2>
          <ol className="mt-1 space-y-1 text-[0.85em]">{r.sources.map((s) => <li key={s.id} className={d.excluded.includes(s.id) ? "line-through opacity-50" : ""}><button onClick={() => p.onCite(s.n)} className="mr-1 font-medium" style={{ color: "var(--doc-accent)" }}>[{s.n}]</button>{s.title} — <span className="opacity-70">{s.domain}</span>{s.publishedDate ? `, published ${s.publishedDate.slice(0, 10)}` : ""}, accessed {s.accessDate.slice(0, 10)}{s.completeness === "search_snippet_only" ? " (search snippet only)" : ""}</li>)}</ol></section>)}
    </article>
  );
}
