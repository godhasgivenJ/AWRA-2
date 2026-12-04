"use client";
import {
  BookmarkCheck, CheckCircle2, Copy, Download, ExternalLink, FileCode2, FileText,
  HardDrive, Loader2, Pencil, Plus, RotateCw, Search, Settings2, Trash2, Upload,
} from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { isEvidenceOnlyReport, recite } from "@/lib/awra/doc";
import {
  buildExportFilename, defaultExportOptions, exportJson, MAX_IMPORT_BYTES,
} from "@/lib/awra/export";
import { BUDGETS, MODE_DEFS } from "@/lib/awra/modes";
import type { ModeId, ProgressEvent, Report } from "@/lib/awra/schema";
import { accessTokenHeaders, loadSettings } from "@/lib/awra/settings";
import {
  deleteSavedReport, duplicateSavedReport, importReportBackup, listSavedReports,
  renameSavedReport, saveReportLocal, type HistorySort, type HistoryStatusFilter, type SavedReport,
} from "@/lib/awra/storage";
import { AppHeader, AppLeftSidebar } from "./app-shell";
import { ExportDialog } from "./export-dialog";
import { Reveal } from "./reveal";

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function formatLengthBadge(r: SavedReport): string {
  const len = r.reportLength ?? r.doc.report.reportLength ?? "standard";
  const custom = r.customLength ?? r.doc.report.customLength;
  if (len === "custom" && custom) return `Custom (${custom})`;
  return len[0].toUpperCase() + len.slice(1);
}

export function HistoryView({ heading = "Saved Reports" }: { heading?: string }) {
  const sp = useSearchParams();
  const savedLater = sp?.get("saved") === "later";

  const [items, setItems] = useState<SavedReport[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [query, setQuery] = useState("");
  const [mode, setMode] = useState<ModeId | "all">("all");
  const [statusFilter, setStatusFilter] = useState<HistoryStatusFilter>("all");
  const [sort, setSort] = useState<HistorySort>("updated");
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [exportItem, setExportItem] = useState<SavedReport | null>(null);
  const [pdfBusyId, setPdfBusyId] = useState<string | null>(null);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: "ok" | "err"; text: string } | null>(null);

  const refresh = useCallback(async () => {
    const list = await listSavedReports({ query, mode, status: statusFilter, sort });
    setItems(list);
    setLoaded(true);
  }, [query, mode, statusFilter, sort]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (savedLater) {
      setNotice({
        tone: "ok",
        text: "Report and export preferences preserved locally in IndexedDB. You can reopen or export PDF anytime — even after closing the browser — without repeating research.",
      });
    }
  }, [savedLater]);

  async function onImportFile(file?: File) {
    if (!file) return;
    if (file.size > MAX_IMPORT_BYTES) {
      setNotice({ tone: "err", text: "Import rejected: file exceeds the 5 MB safety limit." });
      return;
    }
    try {
      const text = await file.text();
      const res = await importReportBackup(text);
      if (!res.ok) {
        setNotice({ tone: "err", text: res.error });
        return;
      }
      setNotice({
        tone: "ok",
        text: res.collided
          ? `Imported as "${res.record.title}" with a new ID to avoid overwriting an existing report.`
          : `Imported "${res.record.title}".`,
      });
      await refresh();
    } catch {
      setNotice({ tone: "err", text: "Could not read backup file." });
    }
  }

  async function onQuickExportPdf(r: SavedReport) {
    if (pdfBusyId) return;
    setPdfBusyId(r.id);
    setNotice(null);
    try {
      const prefs = loadSettings();
      const opts = {
        ...defaultExportOptions(r.style),
        ...prefs.exportPrefs,
        ...r.exportOptions,
        template: r.exportOptions?.template ?? r.style.template,
        accent: r.exportOptions?.accent ?? r.style.accent,
      };
      const { generatePdfBlob } = await import("@/lib/awra/pdf-document");
      const blob = await generatePdfBlob(r.doc, r.style, opts);
      const title = opts.customTitle || r.title;
      downloadBlob(blob, buildExportFilename(title, r.doc.report.researchDate, "pdf"));
      setNotice({ tone: "ok", text: `Exported "${title}" to PDF using saved preferences.` });
    } catch (e) {
      setNotice({ tone: "err", text: e instanceof Error ? e.message : "PDF export failed." });
    } finally {
      setPdfBusyId(null);
    }
  }

  function onQuickExportJson(r: SavedReport) {
    try {
      const json = exportJson(r.doc, r.style, r.exportOptions);
      downloadBlob(
        new Blob([json], { type: "application/json;charset=utf-8" }),
        buildExportFilename(r.title, r.doc.report.researchDate, "json"),
      );
      setNotice({ tone: "ok", text: `Downloaded JSON backup for "${r.title}".` });
    } catch (e) {
      setNotice({ tone: "err", text: e instanceof Error ? e.message : "JSON export failed." });
    }
  }

  async function onInlineRetryAnalysis(r: SavedReport) {
    if (retryingId) return;
    if (r.id.startsWith("rpt_mock")) {
      setNotice({ tone: "err", text: "Sample mock reports do not make live AI calls." });
      return;
    }
    setRetryingId(r.id);
    setNotice(null);
    let nextReport: Report | null = null;
    try {
      const prefs = loadSettings();
      const res = await fetch("/api/awra/retry", {
        method: "POST",
        headers: { "content-type": "application/json", ...accessTokenHeaders() },
        body: JSON.stringify({
          report: r.doc.report,
          reportLength: r.reportLength ?? prefs.defaultLength,
          customLength: r.customLength ?? prefs.defaultCustomLength,
        }),
      });
      if (!res.ok || !res.body) {
        const j = await res.json().catch(() => null);
        throw new Error(j?.error?.message ?? `Retry failed (${res.status})`);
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
          if (ev.type === "report") nextReport = ev.report;
          else if (ev.type === "error") throw new Error(ev.error.message);
        }
      }
      if (nextReport) {
        const savedRes = await saveReportLocal({
          doc: { ...r.doc, report: recite(nextReport) },
          style: r.style,
          exportOptions: r.exportOptions,
          createdAt: r.createdAt,
        });
        if (!savedRes.ok) throw new Error(savedRes.error);
        await refresh();
        setNotice({
          tone: nextReport.status === "complete" ? "ok" : "err",
          text:
            nextReport.status === "complete"
              ? `AI analysis completed for "${nextReport.title}" (0 website fetches, 0 external searches).`
              : `AI retry ended with partial status: ${nextReport.partialReason ?? "unavailable"}.`,
        });
      }
    } catch (e) {
      setNotice({ tone: "err", text: e instanceof Error ? e.message : "Retry AI Analysis failed." });
    } finally {
      setRetryingId(null);
    }
  }

  return (
    <div className="flex min-h-screen flex-col text-[16px]">
      <AppHeader />
      <AppLeftSidebar />

      <main className="mx-auto w-full max-w-[1140px] flex-1 px-4 py-10 sm:px-6">
        <Reveal>
          <div className="flex flex-wrap items-end justify-between gap-4 border-b pb-6">
            <div>
              <p className="mb-2 inline-flex items-center gap-2 font-aw-mono text-[13px] uppercase tracking-wider text-aw-muted">
                <BookmarkCheck size={15} className="text-aw-accent" />
                <span>Local Browser Library · IndexedDB</span>
              </p>
              <h1 className="text-[36px] font-medium tracking-[-0.032em] sm:text-[44px]">{heading}</h1>
              <p className="mt-2 flex items-center gap-2 text-[15px] text-aw-muted">
                <HardDrive size={17} className="shrink-0 text-aw-accent" />
                <span>
                  Completed and partial reports persist locally in this browser across sessions — reopen or export PDF anytime with zero API calls.
                </span>
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2.5 text-[15px]">
              <label className="inline-flex h-11 cursor-pointer items-center gap-2 rounded-md border bg-aw-surface/90 px-4 font-medium backdrop-blur-sm transition-colors hover:bg-aw-elevated">
                <Upload size={18} />
                <span>Import JSON</span>
                <input
                  type="file"
                  accept=".json,application/json"
                  onChange={(e) => {
                    void onImportFile(e.target.files?.[0]);
                    e.target.value = "";
                  }}
                  className="hidden"
                />
              </label>
              <Link
                href="/awra"
                className="inline-flex h-11 items-center gap-2 rounded-md bg-aw-accent px-5 font-semibold text-white shadow-sm hover:brightness-110"
              >
                <Plus size={19} />
                <span>New Research</span>
              </Link>
            </div>
          </div>
        </Reveal>

        {notice && (
          <div
            role="status"
            className={`mt-5 flex items-start gap-2.5 rounded-lg border px-4 py-3.5 text-[15px] backdrop-blur-sm ${
              notice.tone === "err"
                ? "border-aw-accent/60 bg-aw-surface/92 text-aw-accent"
                : "border-emerald-500/40 bg-aw-surface/92 text-aw-fg"
            }`}
          >
            {notice.tone === "ok" && <CheckCircle2 size={18} className="mt-0.5 shrink-0 text-emerald-500" />}
            <span>{notice.text}</span>
          </div>
        )}

        {/* Search, Filter & Sort Controls */}
        <Reveal className="mt-7 grid gap-3 sm:grid-cols-2 lg:grid-cols-[1fr_auto_auto_auto]">
          <div className="flex h-11 items-center gap-2.5 rounded-lg border bg-aw-surface/90 px-3.5 backdrop-blur-sm">
            <Search size={19} className="shrink-0 text-aw-muted" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search by report title, domain, or mode…"
              aria-label="Search saved reports"
              className="w-full bg-transparent text-[16px] outline-none placeholder:text-aw-muted/60"
            />
          </div>
          <select
            value={mode}
            onChange={(e) => setMode(e.target.value as ModeId | "all")}
            aria-label="Filter by research mode"
            className="h-11 rounded-lg border bg-aw-surface/90 px-3.5 text-[15px] text-aw-fg backdrop-blur-sm"
          >
            <option value="all">All modes</option>
            {MODE_DEFS.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as HistoryStatusFilter)}
            aria-label="Filter by report status"
            className="h-11 rounded-lg border bg-aw-surface/90 px-3.5 text-[15px] text-aw-fg backdrop-blur-sm"
          >
            <option value="all">All statuses</option>
            <option value="complete">Completed</option>
            <option value="partial">Partial / Retryable</option>
          </select>
          <select
            value={sort}
            onChange={(e) => setSort(e.target.value as HistorySort)}
            aria-label="Sort saved reports"
            className="h-11 rounded-lg border bg-aw-surface/90 px-3.5 text-[15px] text-aw-fg backdrop-blur-sm"
          >
            <option value="updated">Sort: Last modified</option>
            <option value="created">Sort: Date created</option>
            <option value="title">Sort: Title (A–Z)</option>
            <option value="sources">Sort: Most sources</option>
          </select>
        </Reveal>

        {/* Editorial List Layout */}
        {loaded && items.length === 0 ? (
          <div className="mt-8 rounded-xl border bg-aw-surface/90 p-12 text-center backdrop-blur-md">
            <FileText size={32} className="mx-auto mb-3 text-aw-muted" />
            <p className="text-[20px] font-medium text-aw-fg">No saved reports match your current filter.</p>
            <p className="mx-auto mt-2 max-w-xl text-[15px] text-aw-muted">
              Completed and partial research reports are stored automatically in your browser&apos;s IndexedDB so you can close AWRA, reopen later, and export PDFs without re-running research.
            </p>
            <div className="mt-6 flex justify-center gap-3">
              <Link
                href="/awra/workspace?mock=1"
                className="inline-flex h-10 items-center gap-2 rounded-md border bg-aw-bg px-4 text-[15px] font-medium text-aw-fg hover:bg-aw-elevated"
              >
                <span>Open Sample Report</span>
              </Link>
              <Link
                href="/awra"
                className="inline-flex h-10 items-center gap-2 rounded-md bg-aw-accent px-4 text-[15px] font-medium text-white hover:brightness-110"
              >
                <Plus size={18} />
                <span>Start New Research</span>
              </Link>
            </div>
          </div>
        ) : (
          <ul className="mt-6 divide-y rounded-xl border bg-aw-surface/94 shadow-xl shadow-black/15 backdrop-blur-md">
            {items.map((r) => {
              const evidenceOnly = isEvidenceOnlyReport(r.doc.report);
              const aiBudget = BUDGETS[r.depth]?.aiAttempts ?? 3;
              const isBusyPdf = pdfBusyId === r.id;
              const isRetrying = retryingId === r.id;

              return (
                <li key={r.id} className="p-5 transition-colors hover:bg-aw-elevated/35 sm:p-6">
                  <div className="flex flex-col justify-between gap-5 lg:flex-row lg:items-start">
                    {/* Left: Editorial Report Metadata */}
                    <div className="min-w-0 flex-1 space-y-2.5">
                      <div className="flex flex-wrap items-center gap-2.5">
                        <span
                          className={`inline-flex items-center rounded-md border px-2.5 py-0.5 font-aw-mono text-[12px] font-medium uppercase tracking-wider ${
                            r.status === "partial"
                              ? "border-amber-500/60 bg-amber-500/15 text-aw-accent"
                              : "border-emerald-500/40 bg-emerald-500/10 text-emerald-500"
                          }`}
                        >
                          {r.status === "partial"
                            ? evidenceOnly
                              ? "Evidence-Only · Retryable"
                              : "Partial Report"
                            : "Completed"}
                        </span>
                        <span className="font-aw-mono text-[14px] text-aw-muted">
                          {r.primaryDomain}
                          {r.websites.length > 1 ? ` +${r.websites.length - 1}` : ""}
                        </span>
                      </div>

                      {renamingId === r.id ? (
                        <form
                          onSubmit={async (e) => {
                            e.preventDefault();
                            if (renameDraft.trim()) await renameSavedReport(r.id, renameDraft);
                            setRenamingId(null);
                            await refresh();
                          }}
                          className="flex flex-wrap items-center gap-2"
                        >
                          <input
                            autoFocus
                            value={renameDraft}
                            onChange={(e) => setRenameDraft(e.target.value)}
                            maxLength={200}
                            aria-label="New report title"
                            className="h-10 min-w-[240px] flex-1 rounded-md border bg-aw-bg px-3.5 text-[17px] outline-none focus:border-aw-muted"
                          />
                          <button type="submit" className="h-10 rounded-md bg-aw-accent px-4 text-[15px] font-medium text-white">
                            Save Title
                          </button>
                          <button type="button" onClick={() => setRenamingId(null)} className="h-10 rounded-md border px-3.5 text-[15px]">
                            Cancel
                          </button>
                        </form>
                      ) : (
                        <Link
                          href={`/awra/workspace?id=${encodeURIComponent(r.id)}`}
                          className="block text-[21px] font-medium leading-snug tracking-[-0.02em] text-aw-fg transition-colors hover:text-aw-accent sm:text-[23px]"
                        >
                          {r.title}
                        </Link>
                      )}

                      {/* Rich Editorial Metadata Line */}
                      <dl className="flex flex-wrap items-center gap-x-4 gap-y-1.5 pt-0.5 font-aw-mono text-[13px] text-aw-muted">
                        <div className="flex items-center gap-1.5">
                          <dt className="opacity-70">Mode:</dt>
                          <dd className="text-aw-fg/90">{r.modeLabel}</dd>
                        </div>
                        <span>·</span>
                        <div className="flex items-center gap-1.5">
                          <dt className="opacity-70">Depth:</dt>
                          <dd className="capitalize text-aw-fg/90">{r.depth}</dd>
                        </div>
                        <span>·</span>
                        <div className="flex items-center gap-1.5">
                          <dt className="opacity-70">Length:</dt>
                          <dd className="text-aw-fg/90">{formatLengthBadge(r)}</dd>
                        </div>
                        <span>·</span>
                        <div className="flex items-center gap-1.5">
                          <dt className="opacity-70">Sources:</dt>
                          <dd className="text-aw-fg/90">{r.sourceCount}</dd>
                        </div>
                        <span>·</span>
                        <div className="flex items-center gap-1.5">
                          <dt className="opacity-70">Created:</dt>
                          <dd>{r.createdAt.slice(0, 10)}</dd>
                        </div>
                        <span>·</span>
                        <div className="flex items-center gap-1.5">
                          <dt className="opacity-70">Modified:</dt>
                          <dd>{r.updatedAt.slice(0, 10)} {r.updatedAt.slice(11, 16)}</dd>
                        </div>
                      </dl>

                      {r.status === "partial" && r.doc.report.partialReason && (
                        <p className="text-[14px] text-aw-muted">
                          {r.doc.report.partialReason}
                        </p>
                      )}
                    </div>

                    {/* Right: Prominent Editorial Actions */}
                    <div className="flex shrink-0 flex-wrap items-center gap-2 text-[14px]">
                      <Link
                        href={`/awra/workspace?id=${encodeURIComponent(r.id)}`}
                        className="inline-flex h-10 items-center gap-2 rounded-md border bg-aw-bg/80 px-3.5 font-medium text-aw-fg transition-colors hover:bg-aw-elevated"
                      >
                        <ExternalLink size={17} />
                        <span>Open</span>
                      </Link>

                      {r.status === "partial" && (
                        <button
                          type="button"
                          disabled={isRetrying}
                          onClick={() => void onInlineRetryAnalysis(r)}
                          title={`Retry AI Analysis using ${r.sourceCount} saved sources (up to ${aiBudget} AI attempts, 0 page/search calls)`}
                          className="inline-flex h-10 items-center gap-2 rounded-md border border-amber-500/60 bg-amber-500/15 px-3.5 font-medium text-aw-fg transition-colors hover:bg-amber-500/25 disabled:opacity-50"
                        >
                          {isRetrying ? <Loader2 size={17} className="animate-spin text-aw-accent" /> : <RotateCw size={17} className="text-aw-accent" />}
                          <span>{isRetrying ? "Analysing…" : "Retry AI Analysis"}</span>
                        </button>
                      )}

                      <button
                        type="button"
                        disabled={isBusyPdf}
                        onClick={() => void onQuickExportPdf(r)}
                        title="Download A4 PDF immediately using saved template & preferences (0 API calls)"
                        className="inline-flex h-10 items-center gap-2 rounded-md bg-aw-accent px-4 font-semibold text-white shadow-sm transition-all hover:brightness-110 disabled:opacity-50"
                      >
                        {isBusyPdf ? <Loader2 size={17} className="animate-spin" /> : <Download size={17} />}
                        <span>{isBusyPdf ? "Rendering…" : "Export PDF"}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => onQuickExportJson(r)}
                        title="Download portable AWRA JSON backup"
                        className="inline-flex h-10 items-center gap-1.5 rounded-md border bg-aw-bg/80 px-3 font-medium text-aw-fg transition-colors hover:bg-aw-elevated"
                      >
                        <FileCode2 size={17} />
                        <span>Export JSON</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => setExportItem(r)}
                        title="Customize template, branding, or export HTML/Markdown"
                        aria-label="Export options and preview"
                        className="flex h-10 w-10 items-center justify-center rounded-md border bg-aw-bg/80 text-aw-muted transition-colors hover:bg-aw-elevated hover:text-aw-fg"
                      >
                        <Settings2 size={17} />
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setRenamingId(r.id);
                          setRenameDraft(r.title);
                        }}
                        title="Rename report"
                        aria-label="Rename report"
                        className="flex h-10 w-10 items-center justify-center rounded-md border bg-aw-bg/80 text-aw-muted transition-colors hover:bg-aw-elevated hover:text-aw-fg"
                      >
                        <Pencil size={17} />
                      </button>

                      <button
                        type="button"
                        onClick={async () => {
                          const res = await duplicateSavedReport(r.id);
                          if (!res.ok) setNotice({ tone: "err", text: res.error });
                          else setNotice({ tone: "ok", text: `Duplicated as "${res.record.title}".` });
                          await refresh();
                        }}
                        title="Duplicate report"
                        aria-label="Duplicate report"
                        className="flex h-10 w-10 items-center justify-center rounded-md border bg-aw-bg/80 text-aw-muted transition-colors hover:bg-aw-elevated hover:text-aw-fg"
                      >
                        <Copy size={17} />
                      </button>

                      <button
                        type="button"
                        onClick={async () => {
                          if (!confirm(`Delete saved report "${r.title}" from this browser?`)) return;
                          await deleteSavedReport(r.id);
                          await refresh();
                        }}
                        title="Delete report"
                        aria-label="Delete report"
                        className="flex h-10 w-10 items-center justify-center rounded-md border bg-aw-bg/80 text-aw-muted transition-colors hover:bg-aw-elevated hover:text-red-500"
                      >
                        <Trash2 size={17} />
                      </button>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </main>

      {exportItem && (
        <ExportDialog
          d={exportItem.doc}
          style={exportItem.style}
          initialOpts={exportItem.exportOptions}
          onOptsChange={(next) => {
            void saveReportLocal({
              doc: exportItem.doc,
              style: { ...exportItem.style, template: next.template, accent: next.accent },
              exportOptions: next,
              createdAt: exportItem.createdAt,
            }).then(() => refresh());
          }}
          onClose={() => setExportItem(null)}
        />
      )}
    </div>
  );
}
