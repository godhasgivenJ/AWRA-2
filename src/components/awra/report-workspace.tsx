"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Check, ChevronRight, Copy, Download, Eye, EyeOff, History, Info, Link2, MessageSquare, PanelLeft, PanelRight, Pencil, Plus, Quote, Redo2, Palette, Settings2, Undo2 } from "lucide-react";
import { addSection, commit as commitHist, defaultStyle, insertSection, newHist, recite, redo, replaceBlocks, retrieve, TEMPLATES, undo, type DocData, type DocStyle, type TemplateId } from "@/lib/awra/doc";
import { defaultExportOptions, exportMarkdown, type ExportOptions } from "@/lib/awra/export";
import type { Report } from "@/lib/awra/schema";
import { loadSettings } from "@/lib/awra/settings";
import { saveReportLocal, type SavedReport } from "@/lib/awra/storage";
import { ExportDialog } from "./export-dialog";
import { ReportDocument, type AiUi } from "./report-document";
import { Handle, useResize } from "./resize";
import { ChatTab, InfoTab, segmentsToBlocks, SourcesTab, type ChatMsg } from "./side-panel";
import { ThemeToggle } from "./theme-toggle";
import { Wordmark } from "./wordmark";

const MOCK_REASON = "Mock mode: AI actions are disabled (no API calls).";

export function ReportWorkspace({ report, saved, mock, host }: { report: Report; saved?: SavedReport; mock: boolean; host: string }) {
  const [hist, setHist] = useState(() =>
    saved ? { past: [], present: { report: recite(saved.doc.report), hidden: saved.doc.hidden, excluded: saved.doc.excluded }, future: [] } : newHist(report),
  );
  const [style, setStyle] = useState<DocStyle>(() => {
    if (saved?.style) return saved.style;
    const pref = loadSettings().defaultTemplate;
    return { ...defaultStyle(report.citationStyle), template: pref, font: TEMPLATES[pref].font, accent: TEMPLATES[pref].accent };
  });
  const [exportOpts, setExportOpts] = useState<Partial<ExportOptions>>(() => saved?.exportOptions ?? defaultExportOptions());
  const [editing, setEditing] = useState(false);
  const [left, setLeft] = useState(true);
  const [right, setRight] = useState(true);
  const [tab, setTab] = useState<"sources" | "chat" | "info">("sources");
  const [activeN, setActiveN] = useState<number | null>(null);
  const [msgs, setMsgs] = useState<ChatMsg[]>(() => (saved?.chat as ChatMsg[] | undefined) ?? []);
  const [menu, setMenu] = useState<"style" | "export" | null>(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [pending, setPending] = useState<AiUi["pending"]>(null);
  const [aiErr, setAiErr] = useState("");
  const [saveState, setSaveState] = useState<"saving" | "saved" | "error">(saved ? "saved" : "saving");
  const [saveErr, setSaveErr] = useState("");
  const skipFirstSave = useRef(!!saved);
  const needsImmediateSave = useRef(!saved);
  const lock = useRef(false);
  const ctl = useRef<AbortController | null>(null);
  const initial = useRef(report);
  const lw = useResize(250, 190, 360, "left");
  const rw = useResize(380, 300, 560, "right");
  const d = hist.present;
  const commit = useCallback((n: DocData, key?: string) => setHist((h) => commitHist(h, n, key)), []);

  // Debounced local IndexedDB auto-save (immediate on initial save of new report, 600 ms on edits). Zero network/AI calls.
  useEffect(() => {
    if (skipFirstSave.current) {
      skipFirstSave.current = false;
      return;
    }
    setSaveState("saving");
    const delay = needsImmediateSave.current ? 0 : 600;
    needsImmediateSave.current = false;
    const timer = setTimeout(async () => {
      const res = await saveReportLocal({ doc: d, style, exportOptions: exportOpts, chat: msgs });
      if (res.ok) {
        setSaveState("saved");
        setSaveErr("");
        if (typeof window !== "undefined") {
          const sp = new URLSearchParams(window.location.search);
          if (sp.get("id") !== d.report.id) {
            const next = new URLSearchParams();
            next.set("id", d.report.id);
            if (mock) next.set("mock", "1");
            window.history.replaceState(null, "", `${window.location.pathname}?${next.toString()}`);
          }
        }
      } else {
        setSaveState("error");
        setSaveErr(res.error);
      }
    }, delay);
    return () => clearTimeout(timer);
  }, [d, style, exportOpts, msgs, mock]);

  const onCite = useCallback((n: number) => {
    setRight(true);
    setTab("sources");
    setActiveN(n);
    setTimeout(() => document.getElementById(`src-${n}`)?.scrollIntoView({ block: "nearest" }), 30);
  }, []);
  const jumpClaim = useCallback((id: string) => {
    const el = document.querySelector(`#report-doc [data-claims~="${id}"]`) as HTMLElement | null;
    el?.scrollIntoView({ behavior: "smooth", block: "center" });
    el?.classList.add("bg-yellow-200/60");
    setTimeout(() => el?.classList.remove("bg-yellow-200/60"), 1600);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      const typing = /INPUT|TEXTAREA|SELECT/.test(t.tagName);
      if (e.key === "Escape") setMenu(null);
      if (!(e.metaKey || e.ctrlKey) || typing) return;
      const k = e.key.toLowerCase();
      if (k === "z") { e.preventDefault(); setHist((h) => (e.shiftKey ? redo(h) : undo(h))); }
      else if (k === "b") { e.preventDefault(); setLeft((v) => !v); }
      else if (k === "j") { e.preventDefault(); setRight((v) => !v); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  useEffect(() => {
    if (typeof window !== "undefined" && window.innerWidth < 1024) setLeft(false);
  }, []);
  useEffect(() => () => ctl.current?.abort(), []);

  // ---- AI-assisted section editing / regeneration: explicit action, one request ----
  const ai: AiUi = {
    busy,
    pending,
    disabledReason: mock ? MOCK_REASON : null,
    run: async (secId, action, instruction) => {
      if (lock.current || mock) return;
      const sec = d.report.sections.find((s) => s.id === secId);
      if (!sec) return;
      const own = new Set(
        sec.blocks.flatMap((b) =>
          "claimIds" in b ? b.claimIds : "items" in b ? b.items.flatMap((i) => i.claimIds) : "data" in b ? b.data.flatMap((x) => x.claimIds) : [],
        ),
      );
      let claims = d.report.claims.filter((c) => own.has(c.id));
      if (action === "regenerate") {
        const rel = retrieve({ ...d, report: { ...d.report, claims: d.report.claims } }, sec.heading).claims.map((c) => c.id);
        claims = d.report.claims.filter((c) => own.has(c.id) || rel.includes(c.id));
      }
      lock.current = true;
      setBusy(secId);
      setAiErr("");
      const c = new AbortController();
      ctl.current = c;
      try {
        const res = await fetch("/api/awra/edit", {
          method: "POST",
          signal: c.signal,
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            action,
            instruction,
            reportTitle: d.report.title,
            mode: d.report.modeLabel,
            section: { heading: sec.heading, blocks: action === "regenerate" ? [] : sec.blocks },
            claims: claims.slice(0, 30).map((x) => ({
              id: x.id,
              text: x.text.slice(0, 600),
              status: x.status,
              excerpts: x.excerpts.slice(0, 3).map((e) => e.text.slice(0, 400)),
            })),
          }),
        });
        const j = await res.json();
        if (!res.ok) throw new Error(j?.error?.message ?? "Request failed");
        const cited = recite({ ...d.report, sections: [{ id: sec.id, heading: sec.heading, blocks: j.blocks }] }).sections[0].blocks;
        setPending({ secId, blocks: cited, gaps: j.gaps ?? [], action });
      } catch (e) {
        setAiErr(c.signal.aborted ? "Cancelled." : e instanceof Error ? e.message : "Failed");
      } finally {
        lock.current = false;
        setBusy(null);
      }
    },
    cancel: () => ctl.current?.abort(),
    accept: () => { if (pending) { commit(replaceBlocks(d, pending.secId, pending.blocks)); setPending(null); } },
    reject: () => setPending(null),
    canRestore: (id) => {
      const o = initial.current.sections.find((s) => s.id === id);
      const c = d.report.sections.find((s) => s.id === id);
      return !!o && !!c && JSON.stringify(o.blocks) !== JSON.stringify(c.blocks);
    },
    restore: (id) => {
      const o = initial.current.sections.find((s) => s.id === id);
      if (o) commit(replaceBlocks(d, id, o.blocks));
    },
  };

  const copy = () => {
    navigator.clipboard?.writeText(exportMarkdown(d, style, exportOpts));
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  };
  const icon = "flex h-7 w-7 items-center justify-center rounded text-aw-muted hover:bg-aw-elevated hover:text-aw-fg disabled:opacity-30 disabled:hover:bg-transparent";
  const lab = `${icon} w-auto gap-1.5 px-2 text-xs`;
  const visible = d.report.sections;

  return (
    <div className="flex h-screen flex-col overflow-hidden text-sm">
      <header className="relative flex h-10 shrink-0 items-center gap-1 border-b px-2">
        <button className={icon} onClick={() => setLeft((v) => !v)} aria-label="Toggle outline" title="Outline (⌘B)"><PanelLeft size={15} /></button>
        <span className="shrink-0"><Wordmark /></span>
        <ChevronRight size={12} className="mx-0.5 hidden shrink-0 text-aw-muted sm:inline" />
        <span className="hidden min-w-0 items-center gap-1.5 truncate font-aw-mono text-xs text-aw-muted sm:flex"><Link2 size={12} className="shrink-0" /><span className="truncate">{host}</span></span>
        {mock && <span title="Mock sample · no API calls" className="ml-1 hidden shrink-0 whitespace-nowrap rounded border border-aw-accent/50 px-1.5 py-0.5 text-[10px] leading-none text-aw-accent sm:inline">Mock</span>}
        <span
          title={saveErr || "Stored locally in this browser (IndexedDB)"}
          className={`ml-1.5 hidden shrink-0 whitespace-nowrap text-[11px] xl:inline ${saveState === "error" ? "text-aw-accent" : "text-aw-muted"}`}
        >
          {saveState === "saving" ? "Saving…" : saveState === "saved" ? "Saved locally" : "Unable to save"}
        </span>
        <div className="ml-auto flex shrink-0 items-center gap-0.5">
          <button className={lab} onClick={() => setEditing((v) => !v)} aria-pressed={editing} title={editing ? "Switch to preview" : "Edit report (free, no API use)"}>{editing ? <Eye size={14} /> : <Pencil size={14} />}<span className="hidden md:inline">{editing ? "Preview" : "Edit"}</span></button>
          <button className={`${lab} hidden sm:flex`} onClick={() => { commit(addSection(d)); setEditing(true); }} title="Add section"><Plus size={14} /><span className="hidden md:inline">Section</span></button>
          <button className={icon} disabled={!hist.past.length} onClick={() => setHist(undo)} aria-label="Undo" title="Undo (⌘Z)"><Undo2 size={14} /></button>
          <button className={icon} disabled={!hist.future.length} onClick={() => setHist(redo)} aria-label="Redo" title="Redo (⇧⌘Z)"><Redo2 size={14} /></button>
          <button className={lab} onClick={() => setMenu(menu === "style" ? null : "style")} aria-expanded={menu === "style"} title="Document style"><Palette size={14} /><span className="hidden md:inline">Style</span></button>
          <button className={`${lab} hidden sm:flex`} onClick={copy} title="Copy report as Markdown">{copied ? <Check size={14} className="text-aw-accent" /> : <Copy size={14} />}<span className="hidden md:inline">{copied ? "Copied" : "Copy"}</span></button>
          <button className={lab} onClick={() => setMenu("export")} title="Export PDF, Markdown, HTML, or JSON"><Download size={14} /><span className="hidden md:inline">Export</span></button>
          <Link href="/awra/history" className={`${icon} hidden sm:flex`} aria-label="Research history" title="Research history"><History size={14} /></Link>
          <Link href="/awra/settings" className={`${icon} hidden sm:flex`} aria-label="Settings" title="Settings"><Settings2 size={14} /></Link>
          <ThemeToggle />
          <button className={`${icon} hidden sm:flex`} onClick={() => { if (right && tab === "sources") setRight(false); else { setRight(true); setTab("sources"); } }} aria-label="Toggle sources panel" title="Sources panel"><Quote size={14} /></button>
          <button className={`${icon} hidden sm:flex`} onClick={() => { if (right && tab === "chat") setRight(false); else { setRight(true); setTab("chat"); } }} aria-label="Toggle chat panel" title="Chat panel"><MessageSquare size={14} /></button>
          <button className={icon} onClick={() => setRight((v) => !v)} aria-label="Toggle side panel" title="Side panel (⌘J)"><PanelRight size={15} /></button>
        </div>

        {menu === "style" && (
          <div className="absolute right-2 top-10 z-30 w-72 max-w-[calc(100vw-1rem)] space-y-3 rounded-lg border bg-aw-elevated p-3 text-xs shadow-xl shadow-black/30">
            <div className="grid grid-cols-3 gap-1">{(Object.keys(TEMPLATES) as TemplateId[]).map((t) => (
              <button key={t} onClick={() => setStyle({ ...style, template: t, font: TEMPLATES[t].font, accent: TEMPLATES[t].accent })} aria-pressed={style.template === t} className={`rounded border px-1 py-1.5 ${style.template === t ? "border-aw-accent" : ""}`}>
                <span className="block text-[11px]" style={{ fontFamily: t === "academic" || t === "editorial" ? "Georgia, serif" : t === "technology" ? "ui-monospace, monospace" : undefined, color: TEMPLATES[t].accent }}>Aa</span>{TEMPLATES[t].label}</button>))}</div>
            <div className="grid grid-cols-2 items-center gap-2">
              <label>Accent <input type="color" value={style.accent} onChange={(e) => setStyle({ ...style, accent: e.target.value })} className="ml-1 h-5 w-8 bg-transparent align-middle" /></label>
              <label>Font <select value={style.font} onChange={(e) => setStyle({ ...style, font: e.target.value as DocStyle["font"] })} className="ml-1 rounded border bg-aw-bg px-1"><option value="sans">Sans</option><option value="serif">Serif</option><option value="mono">Mono</option></select></label>
              <label>Size <select value={style.size} onChange={(e) => setStyle({ ...style, size: e.target.value as DocStyle["size"] })} className="ml-1 rounded border bg-aw-bg px-1"><option value="sm">Small</option><option value="md">Medium</option><option value="lg">Large</option></select></label>
              <label>Citations <select value={style.citation} onChange={(e) => setStyle({ ...style, citation: e.target.value as DocStyle["citation"] })} className="ml-1 rounded border bg-aw-bg px-1"><option value="list">List only</option><option value="key">Key claims</option><option value="full">Fully cited</option></select></label>
            </div>
            {([["showSummary", "Executive summary"], ["showToc", "Table of contents"], ["showSources", "Source appendix"]] as const).map(([k, l]) => (
              <label key={k} className="flex items-center justify-between">{l}<input type="checkbox" checked={style[k]} onChange={(e) => setStyle({ ...style, [k]: e.target.checked })} className="accent-[#f54e00]" /></label>))}
            <p className="text-[10px] text-aw-muted">Styling is local and uses no API requests.</p>
          </div>
        )}
      </header>

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        {left && (<>
          <aside style={{ ["--lw" as string]: `${lw.w}px` }} className="flex max-h-[38vh] w-full shrink-0 flex-col border-b bg-aw-surface lg:max-h-none lg:w-[var(--lw)] lg:border-b-0">
            <div className="m-2 flex gap-1">
              <Link href="/awra" className="flex h-7 flex-1 items-center gap-1.5 rounded border px-2 text-xs hover:bg-aw-elevated"><Plus size={13} />New research</Link>
              <Link href="/awra/history" className="flex h-7 items-center gap-1 rounded border px-2 text-xs text-aw-muted hover:bg-aw-elevated hover:text-aw-fg" title="Saved history"><History size={12} /></Link>
              <Link href="/awra/settings" className="flex h-7 items-center gap-1 rounded border px-2 text-xs text-aw-muted hover:bg-aw-elevated hover:text-aw-fg lg:hidden" title="Settings"><Settings2 size={12} /></Link>
            </div>
            <div className="px-3 pb-1 pt-1 text-[10px] uppercase tracking-wider text-aw-muted">Outline</div>
            <ol className="min-h-0 flex-1 overflow-y-auto px-1 text-xs">
              {d.report.executiveSummary.text && <li><a href="#sec-summary" className="block truncate rounded px-2 py-1 text-aw-muted hover:bg-aw-elevated hover:text-aw-fg">Executive summary</a></li>}
              {visible.map((s, i) => (
                <li key={s.id}><a href={`#sec-${s.id}`} className={`flex items-center gap-1.5 truncate rounded px-2 py-1 hover:bg-aw-elevated ${d.hidden.includes(s.id) ? "text-aw-muted/50 line-through" : "text-aw-muted hover:text-aw-fg"}`}>
                  <span className="font-aw-mono text-[10px] opacity-60">{i + 1}</span><span className="truncate">{s.heading}</span>{d.hidden.includes(s.id) && <EyeOff size={10} />}</a></li>))}
              <li><a href="#sec-limitations" className="block truncate rounded px-2 py-1 text-aw-muted hover:bg-aw-elevated hover:text-aw-fg">Research limitations</a></li>
              <li><a href="#sec-transparency" className="block truncate rounded px-2 py-1 text-aw-muted hover:bg-aw-elevated hover:text-aw-fg">Research transparency</a></li>
              {style.showSources && <li><a href="#sec-sources" className="block truncate rounded px-2 py-1 text-aw-muted hover:bg-aw-elevated hover:text-aw-fg">Sources ({d.report.sources.length})</a></li>}
            </ol>
            <div className="border-t p-3 text-[11px] text-aw-muted">
              <p className="mb-1 text-[10px] uppercase tracking-wider">Research</p>
              <p>{d.report.modeLabel} · {d.report.depth}</p><p>{d.report.researchDate.slice(0, 10)}</p><p className="truncate">{d.report.websites.join(", ")}</p>
              <p>{d.report.sources.length} sources · {d.report.claims.length} claims</p>{d.report.status === "partial" && <p className="text-aw-accent">Partial report</p>}
              <p className={`mt-1 text-[10px] ${saveState === "error" ? "text-aw-accent" : ""}`}>
                {saveState === "saving" ? "Saving…" : saveState === "saved" ? "Saved locally" : saveErr || "Unable to save"}
              </p>
            </div>
          </aside><div className="hidden lg:contents"><Handle r={lw} /></div></>)}

        <main className="min-h-0 min-w-0 flex-1 overflow-y-auto bg-aw-bg px-3 py-6" onClick={() => menu === "style" && setMenu(null)}>
          {aiErr && <p role="alert" className="mx-auto mb-3 max-w-[44rem] text-xs text-aw-accent">{aiErr}</p>}
          <ReportDocument d={d} style={style} editing={editing} activeN={activeN} onCite={onCite} commit={commit} ai={ai} />
        </main>

        {right && (<><Handle r={rw} />
          <aside style={{ ["--rw" as string]: `${rw.w}px` }} className="flex max-h-[55vh] shrink-0 flex-col border-t bg-aw-surface lg:max-h-none lg:w-[var(--rw)] lg:border-t-0">
            <div role="tablist" className="flex h-9 shrink-0 items-center gap-0.5 border-b px-1.5">
              {([["sources", Quote, "Sources"], ["chat", MessageSquare, "Chat"], ["info", Info, "Research"]] as const).map(([id, Icon, l]) => (
                <button key={id} role="tab" aria-selected={tab === id} onClick={() => setTab(id)} className={`flex h-6 items-center gap-1.5 rounded px-2 text-xs ${tab === id ? "bg-aw-elevated text-aw-fg" : "text-aw-muted hover:text-aw-fg"}`}><Icon size={12} />{l}</button>))}
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">
              {tab === "sources" && <SourcesTab d={d} activeN={activeN} setActiveN={setActiveN} commit={commit} jumpClaim={jumpClaim} />}
              {tab === "chat" && <ChatTab d={d} mock={mock} msgs={msgs} setMsgs={setMsgs} activeN={activeN} onCite={onCite} insert={(h, segs) => { commit(insertSection(d, h, segmentsToBlocks(segs))); setEditing(false); }}
                researchHref={(s) => `/awra/workspace?url=${encodeURIComponent(d.report.websites[0])}&mode=custom&depth=quick&q=${encodeURIComponent(s)}`} />}
              {tab === "info" && <InfoTab d={d} />}
            </div>
          </aside></>)}
      </div>

      {menu === "export" && (
        <ExportDialog
          d={d}
          style={style}
          chat={msgs}
          initialOpts={exportOpts}
          onOptsChange={(next) => {
            setExportOpts(next);
            if (next.template !== style.template || next.accent !== style.accent) {
              setStyle((prev) => ({ ...prev, template: next.template, accent: next.accent }));
            }
          }}
          onClose={() => setMenu(null)}
        />
      )}
    </div>
  );
}
