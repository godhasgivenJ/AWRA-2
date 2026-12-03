"use client";
import { Copy, Download, ExternalLink, HardDrive, Pencil, Plus, Search, Trash2, Upload } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { MODE_DEFS } from "@/lib/awra/modes";
import { MAX_IMPORT_BYTES } from "@/lib/awra/export";
import type { ModeId } from "@/lib/awra/schema";
import {
  deleteSavedReport, duplicateSavedReport, importReportBackup, listSavedReports,
  renameSavedReport, type HistorySort, type SavedReport,
} from "@/lib/awra/storage";
import { ExportDialog } from "./export-dialog";
import { ThemeToggle } from "./theme-toggle";
import { Wordmark } from "./wordmark";

export function HistoryView() {
  const [items, setItems] = useState<SavedReport[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [query, setQuery] = useState("");
  const [mode, setMode] = useState<ModeId | "all">("all");
  const [sort, setSort] = useState<HistorySort>("updated");
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [exportItem, setExportItem] = useState<SavedReport | null>(null);
  const [notice, setNotice] = useState<{ tone: "ok" | "err"; text: string } | null>(null);

  const refresh = useCallback(async () => {
    const list = await listSavedReports({ query, mode, sort });
    setItems(list);
    setLoaded(true);
  }, [query, mode, sort]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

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

  return (
    <div className="flex min-h-screen flex-col text-sm">
      <header className="flex h-12 items-center justify-between border-b px-4">
        <Wordmark />
        <nav className="flex items-center gap-1 text-xs text-aw-muted">
          <Link href="/awra" className="rounded px-2 py-1 hover:bg-aw-elevated hover:text-aw-fg">Home</Link>
          <Link href="/awra/history" className="rounded bg-aw-elevated px-2 py-1 text-aw-fg">History</Link>
          <Link href="/awra/settings" className="rounded px-2 py-1 hover:bg-aw-elevated hover:text-aw-fg">Settings</Link>
          <ThemeToggle />
        </nav>
      </header>

      <main className="mx-auto w-full max-w-4xl flex-1 px-4 py-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-medium tracking-[-0.025em]">Research history</h1>
            <p className="mt-1 flex items-center gap-1.5 text-xs text-aw-muted">
              <HardDrive size={12} />
              <span>Stored locally in this browser (IndexedDB). Local storage is not cloud backup — export JSON files for permanent copies.</span>
            </p>
          </div>
          <div className="flex items-center gap-2 text-xs">
            <label className="flex h-8 cursor-pointer items-center gap-1.5 rounded border bg-aw-surface px-3 hover:bg-aw-elevated">
              <Upload size={13} />
              <span>Import JSON</span>
              <input
                type="file"
                accept=".json,application/json"
                onChange={(e) => { void onImportFile(e.target.files?.[0]); e.target.value = ""; }}
                className="hidden"
              />
            </label>
            <Link href="/awra" className="flex h-8 items-center gap-1.5 rounded bg-aw-accent px-3 font-medium text-white hover:brightness-110">
              <Plus size={13} />
              <span>New research</span>
            </Link>
          </div>
        </div>

        {notice && (
          <p role="status" className={`mt-4 rounded border px-3 py-2 text-xs ${notice.tone === "err" ? "border-aw-accent/60 text-aw-accent" : "bg-aw-surface text-aw-fg"}`}>
            {notice.text}
          </p>
        )}

        <div className="mt-6 grid gap-2 sm:grid-cols-[1fr_auto_auto]">
          <div className="flex h-8 items-center gap-2 rounded border bg-aw-surface px-2.5">
            <Search size={13} className="text-aw-muted" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search by report title or website domain…"
              aria-label="Search saved reports"
              className="w-full bg-transparent text-xs outline-none placeholder:text-aw-muted/60"
            />
          </div>
          <select
            value={mode}
            onChange={(e) => setMode(e.target.value as ModeId | "all")}
            aria-label="Filter by research mode"
            className="h-8 rounded border bg-aw-surface px-2.5 text-xs"
          >
            <option value="all">All modes</option>
            {MODE_DEFS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
          </select>
          <select
            value={sort}
            onChange={(e) => setSort(e.target.value as HistorySort)}
            aria-label="Sort reports"
            className="h-8 rounded border bg-aw-surface px-2.5 text-xs"
          >
            <option value="updated">Sort: Last modified</option>
            <option value="created">Sort: Created date</option>
          </select>
        </div>

        {loaded && items.length === 0 ? (
          <div className="mt-10 rounded-lg border bg-aw-surface p-8 text-center text-xs text-aw-muted">
            <p className="text-sm text-aw-fg">No locally saved reports match.</p>
            <p className="mt-1">Completed or imported research reports are saved automatically in this browser with zero API calls.</p>
          </div>
        ) : (
          <ul className="mt-4 divide-y rounded-lg border bg-aw-surface">
            {items.map((r) => (
              <li key={r.id} className="flex flex-col justify-between gap-2 p-3.5 sm:flex-row sm:items-center">
                <div className="min-w-0 flex-1">
                  {renamingId === r.id ? (
                    <form
                      onSubmit={async (e) => {
                        e.preventDefault();
                        if (renameDraft.trim()) await renameSavedReport(r.id, renameDraft);
                        setRenamingId(null);
                        await refresh();
                      }}
                      className="flex items-center gap-1.5"
                    >
                      <input
                        autoFocus
                        value={renameDraft}
                        onChange={(e) => setRenameDraft(e.target.value)}
                        maxLength={200}
                        className="h-7 flex-1 rounded border bg-aw-bg px-2 text-xs outline-none focus:border-aw-muted"
                      />
                      <button type="submit" className="h-7 rounded bg-aw-accent px-2.5 text-xs text-white">Save</button>
                      <button type="button" onClick={() => setRenamingId(null)} className="h-7 rounded border px-2 text-xs">Cancel</button>
                    </form>
                  ) : (
                    <Link href={`/awra/workspace?id=${encodeURIComponent(r.id)}`} className="block truncate font-medium hover:text-aw-accent">
                      {r.title}
                    </Link>
                  )}
                  <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 font-aw-mono text-[11px] text-aw-muted">
                    <span>{r.primaryDomain}</span>
                    <span>·</span>
                    <span>{r.modeLabel}</span>
                    <span>·</span>
                    <span>{r.depth}</span>
                    <span>·</span>
                    <span>{r.sourceCount} sources</span>
                    <span>·</span>
                    <span>{r.createdAt.slice(0, 10)}</span>
                    <span>·</span>
                    <span className={r.status === "partial" ? "text-aw-accent" : ""}>
                      {r.status === "partial" ? "Partial" : "Complete"}
                    </span>
                  </p>
                </div>

                <div className="flex shrink-0 items-center gap-1 text-xs">
                  <Link
                    href={`/awra/workspace?id=${encodeURIComponent(r.id)}`}
                    className="flex h-7 items-center gap-1 rounded border px-2 hover:bg-aw-elevated"
                  >
                    <ExternalLink size={12} />
                    <span>Open</span>
                  </Link>
                  <button
                    type="button"
                    onClick={() => setExportItem(r)}
                    title="Export report"
                    className="flex h-7 items-center gap-1 rounded border px-2 hover:bg-aw-elevated"
                  >
                    <Download size={12} />
                    <span className="hidden md:inline">Export</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => { setRenamingId(r.id); setRenameDraft(r.title); }}
                    title="Rename report"
                    aria-label="Rename report"
                    className="flex h-7 w-7 items-center justify-center rounded border text-aw-muted hover:bg-aw-elevated hover:text-aw-fg"
                  >
                    <Pencil size={12} />
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      const res = await duplicateSavedReport(r.id);
                      if (!res.ok) setNotice({ tone: "err", text: res.error });
                      await refresh();
                    }}
                    title="Duplicate report"
                    aria-label="Duplicate report"
                    className="flex h-7 w-7 items-center justify-center rounded border text-aw-muted hover:bg-aw-elevated hover:text-aw-fg"
                  >
                    <Copy size={12} />
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      if (!confirm(`Delete "${r.title}" from local browser history? This cannot be undone.`)) return;
                      await deleteSavedReport(r.id);
                      await refresh();
                    }}
                    title="Delete report"
                    aria-label="Delete report"
                    className="flex h-7 w-7 items-center justify-center rounded border text-aw-muted hover:bg-aw-elevated hover:text-aw-accent"
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </main>

      {exportItem && (
        <ExportDialog
          d={exportItem.doc}
          style={exportItem.style}
          chat={exportItem.chat}
          initialOpts={exportItem.exportOptions}
          onClose={() => setExportItem(null)}
        />
      )}
    </div>
  );
}
