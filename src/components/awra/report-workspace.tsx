"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertCircle, Check, CheckCircle2, Copy, Download, Eye, EyeOff, FileClock,
  FolderCheck, Info, ListTree, Loader2, Palette, PanelRight, Pencil, Plus,
  Quote, Redo2, RotateCw, Save, Undo2,
} from "lucide-react";
import {
  addSection, commit as commitHist, defaultStyle, isEvidenceOnlyReport, newHist, recite,
  redo, replaceBlocks, resolveReportAppearance, retrieve, styleWithAppearance, TEMPLATES, undo,
  type DocData, type DocStyle, type ReportAppearanceFlags, type TemplateId,
} from "@/lib/awra/doc";
import { defaultExportOptions, exportMarkdown, type ExportOptions } from "@/lib/awra/export";
import { BUDGETS, hostOf } from "@/lib/awra/modes";
import type { ProgressEvent, Report } from "@/lib/awra/schema";
import {
  accessTokenHeaders,
  loadSettings,
  REPORT_APPEARANCE_CONTROLS,
  saveSettings,
} from "@/lib/awra/settings";
import { saveReportLocal, type SavedReport } from "@/lib/awra/storage";
import { useAwraShell } from "./awra-root";
import { ExportDialog } from "./export-dialog";
import { ReportDocument, type AiUi, type RetryAnalysisUi } from "./report-document";
import { Handle, useResize } from "./resize";
import { InfoTab, SourcesTab } from "./side-panel";
import { ThemeToggle } from "./theme-toggle";
import { Wordmark } from "./wordmark";

const MOCK_REASON = "Mock mode: AI actions are disabled (no API calls).";

export function ReportWorkspace({
  report,
  saved,
  mock,
  host,
  autoRetryOnOpen = false,
}: {
  report: Report;
  saved?: SavedReport;
  mock: boolean;
  host: string;
  autoRetryOnOpen?: boolean;
}) {
  const router = useRouter();
  const { setActivity } = useAwraShell();

  const [hist, setHist] = useState(() =>
    saved
      ? { past: [], present: { report: recite(saved.doc.report), hidden: saved.doc.hidden, excluded: saved.doc.excluded }, future: [] }
      : newHist(report),
  );
  const [style, setStyle] = useState<DocStyle>(() => {
    const prefs = loadSettings();
    if (saved?.style) {
      // Preserve per-report overrides; for legacy saved reports without appearance fields, inherit user defaults (all OFF)
      const resolved = resolveReportAppearance(saved.style, prefs.reportAppearance);
      return styleWithAppearance(saved.style, resolved);
    }
    const pref = prefs.defaultTemplate;
    return {
      ...defaultStyle(report.citationStyle, prefs.reportAppearance),
      template: pref,
      font: TEMPLATES[pref].font,
      accent: TEMPLATES[pref].accent,
      showSummary: prefs.exportPrefs.includeSummary,
      showToc: prefs.exportPrefs.includeToc,
      showSources: prefs.exportPrefs.includeSources,
    };
  });
  const [exportOpts, setExportOpts] = useState<Partial<ExportOptions>>(() => {
    const prefs = loadSettings();
    if (saved?.exportOptions) {
      const resolved = resolveReportAppearance(saved.style, prefs.reportAppearance);
      return {
        ...defaultExportOptions(saved.style),
        ...saved.exportOptions,
        includeMissingInformation: saved.exportOptions.includeMissingInformation ?? resolved.includeMissingInformation,
        includeConflictingInformation: saved.exportOptions.includeConflictingInformation ?? resolved.includeConflictingInformation,
        includeResearchLimitations: saved.exportOptions.includeResearchLimitations ?? resolved.includeResearchLimitations,
        includeMethodology: saved.exportOptions.includeMethodology ?? resolved.includeMethodology,
        includeAiDiagnostics: saved.exportOptions.includeAiDiagnostics ?? resolved.includeAiDiagnostics,
      };
    }
    return {
      ...defaultExportOptions(),
      ...prefs.exportPrefs,
      ...prefs.reportAppearance,
      template: prefs.defaultTemplate,
      accent: TEMPLATES[prefs.defaultTemplate].accent,
    };
  });
  const [defaultSavedNote, setDefaultSavedNote] = useState(false);

  const [editing, setEditing] = useState(false);
  const [right, setRight] = useState(true);
  const [tab, setTab] = useState<"outline" | "sources" | "info">("sources");
  const [activeN, setActiveN] = useState<number | null>(null);
  const [menu, setMenu] = useState<"style" | "export" | "urls" | null>(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [pending, setPending] = useState<AiUi["pending"]>(null);
  const [aiErr, setAiErr] = useState("");
  const [retryingAi, setRetryingAi] = useState(false);
  const [retryStage, setRetryStage] = useState("");
  const [saveState, setSaveState] = useState<"saving" | "saved" | "error">(saved ? "saved" : "saving");
  const [savedTime, setSavedTime] = useState<string>(() => (saved?.updatedAt ? saved.updatedAt.slice(11, 16) : ""));
  const [saveErr, setSaveErr] = useState("");
  const [bannerNotice, setBannerNotice] = useState("");

  const retryCtl = useRef<AbortController | null>(null);
  const skipFirstSave = useRef(!!saved);
  const needsImmediateSave = useRef(!saved);
  const lock = useRef(false);
  const ctl = useRef<AbortController | null>(null);
  const initial = useRef(report);
  const autoRetryTriggered = useRef(false);
  const rw = useResize(420, 320, 620, "right");
  const d = hist.present;
  const commit = useCallback((n: DocData, key?: string) => setHist((h) => commitHist(h, n, key)), []);

  // Hydrate persisted workspace sidebar open/collapsed state after mount
  useEffect(() => {
    const prefs = loadSettings();
    setRight(prefs.workspaceSidebarOpen);
  }, []);

  const toggleWorkspaceSidebar = useCallback(() => {
    setRight((prev) => {
      const next = !prev;
      saveSettings({ workspaceSidebarOpen: next });
      return next;
    });
  }, []);

  const updateStyle = useCallback((nextStyle: DocStyle) => {
    const app = resolveReportAppearance(nextStyle);
    setStyle(nextStyle);
    setExportOpts((prev) => ({
      ...prev,
      template: nextStyle.template,
      accent: nextStyle.accent,
      includeSummary: nextStyle.showSummary,
      includeToc: nextStyle.showToc,
      includeSources: nextStyle.showSources,
      ...app,
    }));
    saveSettings({
      defaultTemplate: nextStyle.template,
      exportPrefs: {
        ...loadSettings().exportPrefs,
        includeSummary: nextStyle.showSummary,
        includeToc: nextStyle.showToc,
        includeSources: nextStyle.showSources,
      },
    });
  }, []);

  /** Per-report appearance override (instant preview & export sync, zero API calls, auto-persisted in IndexedDB). */
  const updateReportAppearance = useCallback((patch: Partial<ReportAppearanceFlags>) => {
    setStyle((prev) => styleWithAppearance(prev, patch));
    setExportOpts((prev) => ({ ...prev, ...patch }));
  }, []);

  const saveAppearanceAsDefault = useCallback(() => {
    const app = resolveReportAppearance(style);
    saveSettings({ reportAppearance: app });
    setDefaultSavedNote(true);
    setTimeout(() => setDefaultSavedNote(false), 1800);
  }, [style]);

  const persistNow = useCallback(async (showFeedback = false): Promise<boolean> => {
    setSaveState("saving");
    setSaveErr("");
    const res = await saveReportLocal({ doc: d, style, exportOptions: exportOpts });
    if (res.ok) {
      setSaveState("saved");
      setSavedTime(res.record.updatedAt.slice(11, 16));
      setSaveErr("");
      if (showFeedback) {
        setBannerNotice("Report and document preferences saved locally in IndexedDB.");
        setTimeout(() => setBannerNotice(""), 2600);
      }
      if (typeof window !== "undefined") {
        const sp = new URLSearchParams(window.location.search);
        if (sp.get("id") !== d.report.id) {
          const next = new URLSearchParams();
          next.set("id", d.report.id);
          if (mock) next.set("mock", "1");
          window.history.replaceState(null, "", `${window.location.pathname}?${next.toString()}`);
        }
      }
      return true;
    }
    setSaveState("error");
    setSaveErr(res.error);
    return false;
  }, [d, style, exportOpts, mock]);

  // Automatic local IndexedDB save on arrival (completed & partial reports) and debounced 600ms on edits.
  useEffect(() => {
    if (skipFirstSave.current) {
      skipFirstSave.current = false;
      return;
    }
    const delay = needsImmediateSave.current ? 0 : 600;
    needsImmediateSave.current = false;
    setSaveState("saving");
    const timer = setTimeout(() => {
      void persistNow(false);
    }, delay);
    return () => clearTimeout(timer);
  }, [persistNow]);

  const onSaveAndClose = useCallback(async () => {
    const ok = await persistNow(false);
    if (ok) {
      router.push("/awra/history");
    }
  }, [persistNow, router]);

  const onExportLater = useCallback(async () => {
    const app = resolveReportAppearance(style);
    saveSettings({
      defaultTemplate: style.template,
      exportPrefs: {
        format: exportOpts.format ?? "pdf",
        includeSummary: style.showSummary,
        includeToc: style.showToc,
        ...app,
        includeSources: style.showSources,
        includeExcerpts: exportOpts.includeExcerpts ?? false,
        includePageNumbers: exportOpts.includePageNumbers ?? true,
        includeBranding: exportOpts.includeBranding ?? true,
        orgName: exportOpts.orgName ?? "",
      },
    });
    const ok = await persistNow(false);
    if (ok) {
      router.push("/awra/history?saved=later");
    }
  }, [persistNow, router, style, exportOpts]);

  const onCite = useCallback((n: number) => {
    setRight(true);
    saveSettings({ workspaceSidebarOpen: true });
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
      if (k === "z") {
        e.preventDefault();
        setHist((h) => (e.shiftKey ? redo(h) : undo(h)));
      } else if (k === "s") {
        e.preventDefault();
        void persistNow(true);
      } else if (k === "b") {
        e.preventDefault();
        setRight(true);
        saveSettings({ workspaceSidebarOpen: true });
        setTab("outline");
      } else if (k === "j") {
        e.preventDefault();
        toggleWorkspaceSidebar();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [persistNow, toggleWorkspaceSidebar]);

  useEffect(
    () => () => {
      ctl.current?.abort();
      retryCtl.current?.abort();
      setActivity({ active: false, stageIndex: 0 });
    },
    [setActivity],
  );

  // ---- Explicit Retry AI Analysis without re-scraping or re-searching ----
  const retryAiAnalysis = useCallback(async () => {
    if (retryingAi || lock.current || mock) return;
    setRetryingAi(true);
    setRetryStage("Restoring saved evidence…");
    setAiErr("");
    setActivity({ active: true, stageIndex: 6, stageLabel: "Retrying AI Analysis" });
    const c = new AbortController();
    retryCtl.current = c;
    let nextReport: Report | null = null;
    try {
      const res = await fetch("/api/awra/retry", {
        method: "POST",
        signal: c.signal,
        headers: { "content-type": "application/json", ...accessTokenHeaders() },
        body: JSON.stringify({
          report: d.report,
          reportLength: d.report.reportLength ?? loadSettings().defaultLength,
          customLength: d.report.customLength ?? loadSettings().defaultCustomLength,
        }),
      });
      if (!res.ok || !res.body) {
        const j = await res.json().catch(() => null);
        throw new Error(j?.error?.message ?? `Retry request failed (${res.status})`);
      }
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const lines = buf.split("\n");
        buf = lines.pop() ?? "";
        for (const l of lines) {
          if (!l.trim()) continue;
          const ev = JSON.parse(l) as ProgressEvent;
          if (ev.type === "stage") {
            setRetryStage(ev.label);
            setActivity({ active: true, stageIndex: 7, stageLabel: ev.label });
          } else if (ev.type === "report") {
            nextReport = ev.report;
          } else if (ev.type === "error") {
            setAiErr(ev.error.message);
          }
        }
      }
      if (nextReport) {
        initial.current = nextReport;
        commit({ ...d, report: recite(nextReport) });
      }
    } catch (e) {
      setAiErr(c.signal.aborted ? "Retry AI Analysis cancelled." : e instanceof Error ? e.message : "Retry AI Analysis failed");
    } finally {
      setRetryingAi(false);
      setRetryStage("");
      setActivity({ active: false, stageIndex: 0 });
    }
  }, [retryingAi, mock, d, commit, setActivity]);

  // Support explicit user-initiated Retry AI Analysis navigated from Saved Reports (?retry=1)
  useEffect(() => {
    if (autoRetryOnOpen && !autoRetryTriggered.current && d.report.status === "partial" && !mock) {
      autoRetryTriggered.current = true;
      void retryAiAnalysis();
    }
  }, [autoRetryOnOpen, d.report.status, mock, retryAiAnalysis]);

  const retryUi: RetryAnalysisUi | undefined =
    d.report.status === "partial"
      ? {
          running: retryingAi,
          stageLabel: retryStage,
          disabledReason: mock ? MOCK_REASON : null,
          onRetry: () => void retryAiAnalysis(),
          onCancel: () => retryCtl.current?.abort(),
        }
      : undefined;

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
          headers: { "content-type": "application/json", ...accessTokenHeaders() },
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
    accept: () => {
      if (pending) {
        commit(replaceBlocks(d, pending.secId, pending.blocks));
        setPending(null);
      }
    },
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
    const app = resolveReportAppearance(style);
    navigator.clipboard?.writeText(
      exportMarkdown(d, style, {
        ...defaultExportOptions(style),
        ...exportOpts,
        includeSummary: style.showSummary,
        includeToc: style.showToc,
        includeSources: style.showSources,
        ...app,
      }),
    );
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  };

  const iconBtn =
    "flex h-9 w-9 items-center justify-center rounded-md text-aw-muted transition-colors hover:bg-aw-elevated hover:text-aw-fg disabled:opacity-30 disabled:hover:bg-transparent";
  const labBtn = `${iconBtn} w-auto gap-1.5 px-3 text-[14px] font-medium`;
  const visible = d.report.sections;
  const researchedUrls = d.report.websites.filter(Boolean);
  const primaryDisplayHost = (() => {
    if (mock) return researchedUrls[0] ? hostOf(researchedUrls[0]) : "Sample Preview";
    if (!researchedUrls.length) return host && host !== "acme.example" ? host : "Research Report";
    if (researchedUrls.length === 1) {
      const firstEntity = d.report.plan?.targetEntities?.[0];
      if (firstEntity?.isPlatformHosted && firstEntity.scopedPathPrefix) {
        return `${firstEntity.domain}${firstEntity.scopedPathPrefix}`;
      }
      return hostOf(researchedUrls[0]);
    }
    const leadName =
      d.report.plan?.targetSubject ||
      d.report.plan?.targetEntities?.[0]?.name ||
      d.report.urlCoverage?.[0]?.entityName ||
      hostOf(researchedUrls[0]);
    return `${leadName} · ${researchedUrls.length} URLs`;
  })();

  return (
    <div className="flex h-screen flex-col overflow-hidden text-[14.5px]">
      {/* Top Navigation + Workspace Action Header */}
      <header className="relative z-30 shrink-0 border-b border-aw-border/80 bg-aw-surface/94 px-4 py-2.5 backdrop-blur-md">
        <div className="flex flex-wrap items-center justify-between gap-2">
          {/* Left: Compact AWRA wordmark + actual researched domain/entity summary + subtle save status */}
          <div className="relative flex min-w-0 items-center gap-3">
            <Wordmark compact />
            <span className="hidden h-4 w-px bg-aw-border md:block" aria-hidden="true" />
            <button
              type="button"
              onClick={() => setMenu((m) => (m === "urls" ? null : "urls"))}
              aria-expanded={menu === "urls"}
              title={researchedUrls.join("\n") || primaryDisplayHost}
              className="hidden min-w-0 items-center truncate rounded-md px-1.5 py-1 font-aw-mono text-[13px] text-aw-muted transition-colors hover:bg-aw-elevated/70 hover:text-aw-fg md:flex"
            >
              <span className="max-w-52 truncate">{primaryDisplayHost}</span>
            </button>
            {menu === "urls" && researchedUrls.length > 0 && (
              <div className="absolute left-0 top-10 z-40 w-80 max-w-[calc(100vw-3rem)] rounded-lg border bg-aw-elevated p-3 shadow-lg shadow-black/25">
                <p className="text-[11px] font-medium uppercase tracking-wider text-aw-muted">
                  Researched URLs ({researchedUrls.length})
                  {d.report.urlRelationship ? ` · ${d.report.urlRelationship.replace("_", " + ")}` : ""}
                </p>
                <ul className="mt-2 space-y-1.5 font-aw-mono text-[12px]">
                  {researchedUrls.map((u, idx) => {
                    const cov = d.report.urlCoverage?.[idx];
                    return (
                      <li key={u} className="rounded border bg-aw-bg/65 px-2.5 py-1.5">
                        <p className="truncate text-aw-fg" title={u}>{u}</p>
                        {cov && (
                          <p className="text-[11px] text-aw-muted">
                            {cov.entityName} · {cov.role} · {cov.pagesRetrieved}/{cov.pagesAttempted} pages
                          </p>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
            {mock && (
              <span
                title="Mock sample · zero external API calls"
                className="hidden shrink-0 whitespace-nowrap font-aw-mono text-[11px] text-aw-accent sm:inline"
              >
                Sample Preview
              </span>
            )}
            <span
              role="status"
              aria-live="polite"
              title={saveErr || (saveState === "saved" ? "Stored locally in browser IndexedDB" : "Saving…")}
              className={`hidden items-center gap-1.5 font-aw-mono text-[12px] 2xl:inline-flex ${
                saveState === "error" ? "text-red-400" : "text-aw-muted"
              }`}
            >
              {saveState === "saving" ? (
                <>
                  <Loader2 size={12} className="animate-spin text-aw-accent" />
                  <span>Saving…</span>
                </>
              ) : saveState === "saved" ? (
                <>
                  <CheckCircle2 size={12} className="text-emerald-500" />
                  <span>Saved{savedTime ? ` · ${savedTime}` : ""}</span>
                </>
              ) : (
                <>
                  <AlertCircle size={12} className="text-red-400" />
                  <span>Save failed</span>
                </>
              )}
            </span>
          </div>

          {/* Center: Clean plain-text navigation */}
          <nav aria-label="Main navigation" className="mx-auto hidden items-center gap-6 text-[13.5px] xl:flex">
            <Link href="/awra" className="text-aw-muted transition-colors hover:text-aw-fg">
              Research
            </Link>
            <Link href="/awra/saved" className="text-aw-muted transition-colors hover:text-aw-fg">
              Saved Reports
            </Link>
            <Link href="/awra/history" className="text-aw-muted transition-colors hover:text-aw-fg">
              History
            </Link>
            <Link href="/awra/settings" className="text-aw-muted transition-colors hover:text-aw-fg">
              Settings
            </Link>
          </nav>

          {/* Right: Document Editing, Save, Save & Close, Export Later, Prominent Export PDF & Sidebar Controls */}
          <div className="ml-auto flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              className={labBtn}
              onClick={() => setEditing((v) => !v)}
              aria-pressed={editing}
              title={editing ? "Switch to preview" : "Edit report manually (0 API calls)"}
            >
              {editing ? <Eye size={17} /> : <Pencil size={17} />}
              <span className="hidden sm:inline">{editing ? "Preview" : "Edit"}</span>
            </button>
            <button
              type="button"
              className={`${labBtn} hidden lg:flex`}
              onClick={() => {
                commit(addSection(d));
                setEditing(true);
              }}
              title="Add section"
            >
              <Plus size={17} />
              <span>Section</span>
            </button>
            <button type="button" className={iconBtn} disabled={!hist.past.length} onClick={() => setHist(undo)} aria-label="Undo" title="Undo (⌘Z)">
              <Undo2 size={17} />
            </button>
            <button type="button" className={iconBtn} disabled={!hist.future.length} onClick={() => setHist(redo)} aria-label="Redo" title="Redo (⇧⌘Z)">
              <Redo2 size={17} />
            </button>
            <button
              type="button"
              className={labBtn}
              onClick={() => setMenu(menu === "style" ? null : "style")}
              aria-expanded={menu === "style"}
              title="Document template & typography"
            >
              <Palette size={17} />
              <span className="hidden md:inline">Style</span>
            </button>
            <button type="button" className={`${iconBtn} hidden xl:flex`} onClick={copy} aria-label="Copy Markdown" title="Copy report as Markdown">
              {copied ? <Check size={17} className="text-aw-accent" /> : <Copy size={17} />}
            </button>

            {/* Explicit Retry AI Analysis action for partial/evidence-only reports */}
            {d.report.status === "partial" && (
              <button
                type="button"
                disabled={retryingAi || mock}
                onClick={() => void retryAiAnalysis()}
                title={
                  mock
                    ? MOCK_REASON
                    : `Retry AI Analysis using saved evidence (up to ${BUDGETS[d.report.depth]?.aiAttempts ?? 3} AI attempts · 0 page/search calls)`
                }
                className="inline-flex h-9 items-center gap-1.5 rounded-md border border-amber-500/60 bg-amber-500/15 px-3 text-[14px] font-medium text-aw-fg transition-colors hover:bg-amber-500/25 disabled:opacity-45"
              >
                {retryingAi ? <Loader2 size={16} className="animate-spin text-aw-accent" /> : <RotateCw size={16} className="text-aw-accent" />}
                <span>{retryingAi ? "Analysing…" : isEvidenceOnlyReport(d.report) ? "Retry AI Analysis" : "Re-run AI Analysis"}</span>
              </button>
            )}

            {/* Explicit Save Report action */}
            <button
              type="button"
              onClick={() => void persistNow(true)}
              disabled={saveState === "saving"}
              title={saveErr || "Save current report & edits locally in IndexedDB (⌘S)"}
              className="inline-flex h-9 items-center gap-1.5 rounded-md border bg-aw-bg/75 px-3 text-[14px] font-medium text-aw-fg transition-colors hover:bg-aw-elevated disabled:opacity-50"
            >
              {saveState === "saving" ? (
                <Loader2 size={16} className="animate-spin text-aw-accent" />
              ) : saveState === "error" ? (
                <AlertCircle size={16} className="text-red-400" />
              ) : (
                <Save size={16} className="text-aw-accent" />
              )}
              <span>{saveState === "saving" ? "Saving…" : saveState === "error" ? "Retry Save" : "Save Report"}</span>
            </button>

            {/* Explicit Save and Close action */}
            <button
              type="button"
              onClick={() => void onSaveAndClose()}
              disabled={saveState === "saving"}
              title="Save report locally and go to Saved Reports"
              className="hidden h-9 items-center gap-1.5 rounded-md border bg-aw-bg/75 px-3 text-[14px] font-medium text-aw-fg transition-colors hover:bg-aw-elevated md:inline-flex"
            >
              <FolderCheck size={16} />
              <span>Save and Close</span>
            </button>

            {/* Explicit Export Later action */}
            <button
              type="button"
              onClick={() => void onExportLater()}
              disabled={saveState === "saving"}
              title="Preserve report, template, and export settings in IndexedDB so you can export anytime later"
              className="hidden h-9 items-center gap-1.5 rounded-md border bg-aw-bg/75 px-3 text-[14px] font-medium text-aw-fg transition-colors hover:bg-aw-elevated lg:inline-flex"
            >
              <FileClock size={16} />
              <span>Export Later</span>
            </button>

            {/* Prominent Major Export PDF CTA */}
            <button
              type="button"
              onClick={() => {
                setExportOpts((prev) => ({ ...prev, format: "pdf" }));
                setMenu("export");
              }}
              title="Open Export & PDF Preview workspace (PDF, Markdown, HTML, JSON)"
              className="inline-flex h-10 items-center gap-2 rounded-md bg-aw-accent px-4 text-[15px] font-semibold text-white shadow-sm transition-colors hover:bg-aw-accent-hover"
            >
              <Download size={19} />
              <span>Export PDF</span>
            </button>

            <ThemeToggle />
            <button
              type="button"
              className={iconBtn}
              onClick={toggleWorkspaceSidebar}
              aria-label="Toggle workspace evidence sidebar"
              aria-expanded={right}
              title="Toggle document & sources sidebar (⌘J)"
            >
              <PanelRight size={19} />
            </button>
          </div>
        </div>

        {menu === "style" && (
          <div className="absolute right-3 top-14 z-40 max-h-[82vh] w-84 max-w-[calc(100vw-1.5rem)] space-y-3.5 overflow-y-auto rounded-xl border bg-aw-elevated p-4 text-[14px] shadow-2xl shadow-black/40">
            <div className="grid grid-cols-3 gap-1.5">
              {(Object.keys(TEMPLATES) as TemplateId[]).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => updateStyle({ ...style, template: t, font: TEMPLATES[t].font, accent: TEMPLATES[t].accent })}
                  aria-pressed={style.template === t}
                  className={`rounded-md border px-2 py-2 text-[13px] ${
                    style.template === t ? "border-aw-accent bg-aw-surface font-medium" : "hover:bg-aw-surface/60"
                  }`}
                >
                  <span
                    className="block text-[13px] font-semibold"
                    style={{
                      fontFamily: t === "academic" || t === "editorial" ? "Georgia, serif" : t === "technology" ? "ui-monospace, monospace" : undefined,
                      color: TEMPLATES[t].accent,
                    }}
                  >
                    Aa
                  </span>
                  {TEMPLATES[t].label}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-2 items-center gap-2.5 text-[13px]">
              <label>
                Accent{" "}
                <input
                  type="color"
                  value={style.accent}
                  onChange={(e) => updateStyle({ ...style, accent: e.target.value })}
                  className="ml-1 h-6 w-9 bg-transparent align-middle"
                />
              </label>
              <label>
                Font{" "}
                <select
                  value={style.font}
                  onChange={(e) => updateStyle({ ...style, font: e.target.value as DocStyle["font"] })}
                  className="ml-1 h-7 rounded border bg-aw-bg px-1.5"
                >
                  <option value="sans">Sans</option>
                  <option value="serif">Serif</option>
                  <option value="mono">Mono</option>
                </select>
              </label>
              <label>
                Size{" "}
                <select
                  value={style.size}
                  onChange={(e) => updateStyle({ ...style, size: e.target.value as DocStyle["size"] })}
                  className="ml-1 h-7 rounded border bg-aw-bg px-1.5"
                >
                  <option value="sm">Small</option>
                  <option value="md">Medium</option>
                  <option value="lg">Large</option>
                </select>
              </label>
              <label>
                Citations{" "}
                <select
                  value={style.citation}
                  onChange={(e) => updateStyle({ ...style, citation: e.target.value as DocStyle["citation"] })}
                  className="ml-1 h-7 rounded border bg-aw-bg px-1.5"
                >
                  <option value="list">List only</option>
                  <option value="key">Key claims</option>
                  <option value="full">Fully cited</option>
                </select>
              </label>
            </div>
            {(
              [
                ["showSummary", "Executive summary"],
                ["showToc", "Table of contents"],
                ["showSources", "Source appendix"],
              ] as const
            ).map(([k, l]) => (
              <label key={k} className="flex items-center justify-between text-[13px]">
                {l}
                <input
                  type="checkbox"
                  checked={style[k]}
                  onChange={(e) => updateStyle({ ...style, [k]: e.target.checked })}
                  className="h-4 w-4 accent-aw-accent"
                />
              </label>
            ))}
            <div className="space-y-2 border-t border-aw-border/75 pt-2.5">
              <div className="flex items-center justify-between gap-2">
                <p className="text-[12.5px] font-medium text-aw-fg">Report appearance</p>
                <button
                  type="button"
                  onClick={saveAppearanceAsDefault}
                  className="text-[11.5px] text-aw-muted underline-offset-2 hover:text-aw-fg hover:underline"
                >
                  {defaultSavedNote ? "Saved as default" : "Save as default"}
                </button>
              </div>
              {(() => {
                const app = resolveReportAppearance(style);
                return REPORT_APPEARANCE_CONTROLS.map((ctrl) => (
                  <label key={ctrl.key} className="flex items-center justify-between gap-2 text-[13px]">
                    <span className="text-aw-fg/90">{ctrl.label}</span>
                    <input
                      type="checkbox"
                      checked={app[ctrl.key]}
                      onChange={(e) => updateReportAppearance({ [ctrl.key]: e.target.checked })}
                      className="h-4 w-4 shrink-0 accent-aw-accent"
                    />
                  </label>
                ));
              })()}
            </div>
            <p className="text-[12px] text-aw-muted">Updates preview &amp; exports immediately (zero API requests).</p>
          </div>
        )}
      </header>

      {/* Main Content + Right Collapsible Document & Sources Sidebar (Freed of Chat) */}
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <main className="min-h-0 min-w-0 flex-1 overflow-y-auto px-3 py-7 sm:px-6" onClick={() => menu === "style" && setMenu(null)}>
          {saveState === "error" && saveErr && (
            <p role="alert" className="mx-auto mb-3 max-w-[50rem] rounded-md border border-red-500/60 bg-aw-surface p-3.5 text-[14px] text-red-400">
              <strong>Local storage failed:</strong> {saveErr}
            </p>
          )}
          {bannerNotice && (
            <p role="status" className="mx-auto mb-3 max-w-[50rem] rounded-md border border-emerald-500/50 bg-aw-surface px-4 py-2.5 text-[14px] text-aw-fg">
              {bannerNotice}
            </p>
          )}
          {aiErr && (
            <p role="alert" className="mx-auto mb-3 max-w-[50rem] rounded-md border border-aw-accent/50 bg-aw-surface p-3 text-[14px] text-aw-accent">
              {aiErr}
            </p>
          )}
          <ReportDocument
            d={d}
            style={style}
            editing={editing}
            activeN={activeN}
            onCite={onCite}
            commit={commit}
            ai={ai}
            retryUi={retryUi}
          />
        </main>

        {right && (
          <>
            <Handle r={rw} />
            <aside
              aria-label="Report workspace sidebar"
              style={{ ["--rw" as string]: `${rw.w}px` }}
              className="flex max-h-[55vh] w-full shrink-0 flex-col border-t bg-aw-surface/94 backdrop-blur-md lg:max-h-none lg:w-[var(--rw)] lg:border-t-0"
            >
              <div role="tablist" className="flex h-12 shrink-0 items-center gap-1.5 border-b px-3">
                {(
                  [
                    ["outline", ListTree, "Outline"],
                    ["sources", Quote, `Sources (${d.report.sources.length})`],
                    ["info", Info, "Document"],
                  ] as const
                ).map(([id, Icon, label]) => (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    aria-selected={tab === id}
                    onClick={() => setTab(id)}
                    className={`flex h-9 items-center gap-1.5 rounded-md px-3 text-[14px] transition-colors ${
                      tab === id ? "bg-aw-elevated font-medium text-aw-fg" : "text-aw-muted hover:text-aw-fg"
                    }`}
                  >
                    <Icon size={16} />
                    <span>{label}</span>
                  </button>
                ))}
              </div>

              <div className="min-h-0 flex-1 overflow-y-auto">
                {tab === "outline" && (
                  <div className="flex h-full flex-col justify-between p-3.5 text-[14px]">
                    <ol className="space-y-1">
                      {d.report.executiveSummary.text && (
                        <li>
                          <a href="#sec-summary" className="block truncate rounded-md px-2.5 py-1.5 text-aw-muted hover:bg-aw-elevated hover:text-aw-fg">
                            Executive summary
                          </a>
                        </li>
                      )}
                      {(() => {
                        let visIdx = 0;
                        return visible.map((s) => {
                          const isHid = d.hidden.includes(s.id);
                          const anchor = !isHid ? `#section-${++visIdx}` : `#section-1`;
                          return (
                            <li key={s.id}>
                              <a
                                href={anchor}
                                className={`flex items-center gap-2 truncate rounded-md px-2.5 py-1.5 hover:bg-aw-elevated ${
                                  isHid ? "text-aw-muted/50 line-through" : "text-aw-fg/90 hover:text-aw-fg"
                                }`}
                              >
                                <span className="font-aw-mono text-[12px] text-aw-muted">{isHid ? "—" : `${visIdx}.`}</span>
                                <span className="truncate">{s.heading}</span>
                                {isHid && <EyeOff size={13} />}
                              </a>
                            </li>
                          );
                        });
                      })()}
                      {(() => {
                        const app = resolveReportAppearance(style);
                        return (
                          <>
                            {app.includeConflictingInformation && d.report.conflicts.length > 0 && (
                              <li>
                                <a href="#sec-conflicts" className="block truncate rounded-md px-2.5 py-1.5 text-aw-muted hover:bg-aw-elevated hover:text-aw-fg">
                                  Conflicting information
                                </a>
                              </li>
                            )}
                            {app.includeMissingInformation && d.report.missingInformation.length > 0 && (
                              <li>
                                <a href="#sec-missing" className="block truncate rounded-md px-2.5 py-1.5 text-aw-muted hover:bg-aw-elevated hover:text-aw-fg">
                                  Missing information
                                </a>
                              </li>
                            )}
                            {app.includeResearchLimitations && d.report.limitations.length > 0 && (
                              <li>
                                <a href="#sec-limitations" className="block truncate rounded-md px-2.5 py-1.5 text-aw-muted hover:bg-aw-elevated hover:text-aw-fg">
                                  Research limitations
                                </a>
                              </li>
                            )}
                            {app.includeMethodology && d.report.methodology.length > 0 && (
                              <li>
                                <a href="#sec-methodology" className="block truncate rounded-md px-2.5 py-1.5 text-aw-muted hover:bg-aw-elevated hover:text-aw-fg">
                                  Research methodology &amp; transparency
                                </a>
                              </li>
                            )}
                            {app.includeAiDiagnostics && (
                              <li>
                                <a href="#sec-diagnostics" className="block truncate rounded-md px-2.5 py-1.5 text-aw-muted hover:bg-aw-elevated hover:text-aw-fg">
                                  AI generation diagnostics
                                </a>
                              </li>
                            )}
                          </>
                        );
                      })()}
                      {style.showSources && d.report.sources.length > 0 && (
                        <li>
                          <a href="#sec-sources" className="block truncate rounded-md px-2.5 py-1.5 text-aw-muted hover:bg-aw-elevated hover:text-aw-fg">
                            Sources ({d.report.sources.length})
                          </a>
                        </li>
                      )}
                    </ol>

                    <div className="mt-4 space-y-2.5 rounded-lg border bg-aw-bg/60 p-3.5 text-[13px] text-aw-muted">
                      <p className="font-medium text-aw-fg">
                        {d.report.modeLabel} · {d.report.depth}
                      </p>
                      <p className="truncate font-aw-mono text-[12px]">{d.report.websites.join(", ")}</p>
                      <p className={saveState === "error" ? "text-red-400" : ""}>
                        {saveState === "saving"
                          ? "Saving to browser IndexedDB…"
                          : saveState === "saved"
                            ? `Saved locally in IndexedDB${savedTime ? ` (${savedTime})` : ""}`
                            : saveErr || "Storage error — not saved"}
                      </p>
                      <div className="flex flex-wrap gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => void onSaveAndClose()}
                          className="inline-flex h-8 items-center gap-1.5 rounded border bg-aw-surface px-2.5 text-[13px] text-aw-fg hover:bg-aw-elevated"
                        >
                          <FolderCheck size={14} />
                          <span>Save & Close</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void onExportLater()}
                          className="inline-flex h-8 items-center gap-1.5 rounded border bg-aw-surface px-2.5 text-[13px] text-aw-fg hover:bg-aw-elevated"
                        >
                          <FileClock size={14} />
                          <span>Export Later</span>
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {tab === "sources" && (
                  <SourcesTab d={d} activeN={activeN} setActiveN={setActiveN} commit={commit} jumpClaim={jumpClaim} />
                )}
                {tab === "info" && <InfoTab d={d} />}
              </div>
            </aside>
          </>
        )}
      </div>

      {menu === "export" && (
        <ExportDialog
          d={d}
          style={style}
          initialOpts={{
            ...exportOpts,
            template: style.template,
            accent: style.accent,
            includeSummary: style.showSummary,
            includeToc: style.showToc,
            includeSources: style.showSources,
            ...resolveReportAppearance(style),
          }}
          onOptsChange={(next) => {
            setExportOpts(next);
            saveSettings({
              defaultTemplate: next.template,
              exportPrefs: {
                format: next.format,
                includeSummary: next.includeSummary,
                includeToc: next.includeToc,
                includeMissingInformation: next.includeMissingInformation,
                includeConflictingInformation: next.includeConflictingInformation,
                includeResearchLimitations: next.includeResearchLimitations,
                includeMethodology: next.includeMethodology,
                includeAiDiagnostics: next.includeAiDiagnostics,
                includeSources: next.includeSources,
                includeExcerpts: next.includeExcerpts,
                includePageNumbers: next.includePageNumbers,
                includeBranding: next.includeBranding,
                orgName: next.orgName,
              },
            });
            setStyle((prev) => ({
              ...prev,
              template: next.template,
              accent: next.accent,
              showSummary: next.includeSummary,
              showToc: next.includeToc,
              showSources: next.includeSources,
              showMissing: next.includeMissingInformation,
              showConflicts: next.includeConflictingInformation,
              showLimitations: next.includeResearchLimitations,
              showMethodology: next.includeMethodology,
              showDiagnostics: next.includeAiDiagnostics,
            }));
          }}
          onClose={() => setMenu(null)}
        />
      )}
    </div>
  );
}
