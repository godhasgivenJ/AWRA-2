"use client";
import { BookmarkCheck, ExternalLink, FileText, History, PanelRight, Plus, Search, Settings2, X } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { listSavedReports, type SavedReport } from "@/lib/awra/storage";
import { useAwraShell } from "./awra-root";
import { ThemeToggle } from "./theme-toggle";
import { Wordmark } from "./wordmark";

/**
 * Top bar with separately positioned AWRA wordmark (left), compact horizontally centered
 * navigation pill (center), and theme + collapsible right-sidebar controls (right).
 */
export function AppHeader({ rightExtra }: { rightExtra?: React.ReactNode }) {
  const pathname = usePathname() || "/awra";
  const { sidebarOpen, setSidebarOpen } = useAwraShell();
  const [savedCount, setSavedCount] = useState<number>(0);

  useEffect(() => {
    listSavedReports().then((r) => setSavedCount(r.length));
  }, [sidebarOpen, pathname]);

  const isHome = pathname === "/" || pathname === "/awra";
  const isSaved = pathname.startsWith("/awra/saved");
  const isHistory = pathname.startsWith("/awra/history");
  const isSettings = pathname.startsWith("/awra/settings");

  const pillItem = (active: boolean) =>
    `inline-flex h-9 items-center gap-2 rounded-md px-3.5 text-[15px] font-medium transition-colors ${
      active ? "bg-aw-elevated text-aw-fg shadow-sm" : "text-aw-muted hover:bg-aw-elevated/60 hover:text-aw-fg"
    }`;

  return (
    <header className="relative z-30 mx-auto flex w-full max-w-[1380px] flex-wrap items-center justify-between gap-3 px-4 pt-4 pb-2 sm:px-6">
      {/* Separately positioned AWRA wordmark */}
      <div className="flex items-center gap-3">
        <Wordmark />
      </div>

      {/* Compact horizontally centered navigation pill */}
      <nav
        aria-label="Main navigation"
        className="order-3 mx-auto flex w-full items-center justify-center sm:order-2 sm:w-auto"
      >
        <div className="inline-flex flex-wrap items-center justify-center gap-1 rounded-lg border bg-aw-surface/90 p-1 backdrop-blur-md shadow-sm">
          <Link href="/awra" className={pillItem(isHome)}>
            <Plus size={18} />
            <span>New Research</span>
          </Link>
          <Link href="/awra/saved" className={pillItem(isSaved)}>
            <BookmarkCheck size={18} />
            <span>Saved Reports</span>
            {savedCount > 0 && (
              <span className="rounded bg-aw-bg px-1.5 py-0.5 font-aw-mono text-[12px] text-aw-muted">
                {savedCount}
              </span>
            )}
          </Link>
          <Link href="/awra/history" className={pillItem(isHistory)}>
            <History size={18} />
            <span>History</span>
          </Link>
          <Link href="/awra/settings" className={pillItem(isSettings)}>
            <Settings2 size={18} />
            <span>Settings</span>
          </Link>
        </div>
      </nav>

      {/* Right-aligned utility controls */}
      <div className="order-2 flex items-center gap-1.5 sm:order-3">
        {rightExtra}
        <ThemeToggle />
        <button
          type="button"
          onClick={() => setSidebarOpen((v) => !v)}
          aria-label="Toggle right sidebar"
          aria-expanded={sidebarOpen}
          title="Saved reports sidebar"
          className={`flex h-9 w-9 items-center justify-center rounded-md border bg-aw-surface/85 backdrop-blur-sm transition-colors hover:bg-aw-elevated ${
            sidebarOpen ? "border-aw-accent/60 text-aw-fg" : "text-aw-muted hover:text-aw-fg"
          }`}
        >
          <PanelRight size={19} />
        </button>
      </div>
    </header>
  );
}

/** Collapsible right-side application sidebar showing locally saved reports & quick navigation. */
export function AppRightSidebar() {
  const { sidebarOpen, setSidebarOpen } = useAwraShell();
  const [items, setItems] = useState<SavedReport[]>([]);
  const [query, setQuery] = useState("");

  useEffect(() => {
    if (!sidebarOpen) return;
    listSavedReports({ query }).then(setItems);
  }, [sidebarOpen, query]);

  useEffect(() => {
    if (!sidebarOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSidebarOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [sidebarOpen, setSidebarOpen]);

  if (!sidebarOpen) return null;

  return (
    <>
      <div
        className="fixed inset-0 z-30 bg-black/35 lg:hidden"
        onClick={() => setSidebarOpen(false)}
        aria-hidden="true"
      />
      <aside
        aria-label="Saved reports sidebar"
        className="fixed right-0 top-0 z-40 flex h-screen w-full max-w-[360px] flex-col border-l bg-aw-surface/95 backdrop-blur-md shadow-2xl"
      >
        <div className="flex h-14 shrink-0 items-center justify-between border-b px-4">
          <div className="flex items-center gap-2">
            <BookmarkCheck size={19} className="text-aw-accent" />
            <h2 className="text-[16px] font-medium">Saved Reports</h2>
          </div>
          <button
            type="button"
            onClick={() => setSidebarOpen(false)}
            aria-label="Collapse right sidebar"
            className="flex h-8 w-8 items-center justify-center rounded-md text-aw-muted hover:bg-aw-elevated hover:text-aw-fg"
          >
            <X size={18} />
          </button>
        </div>

        <div className="border-b p-3">
          <div className="flex h-10 items-center gap-2 rounded-md border bg-aw-bg px-3">
            <Search size={16} className="shrink-0 text-aw-muted" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter saved reports…"
              aria-label="Filter saved reports"
              className="w-full bg-transparent text-[15px] outline-none placeholder:text-aw-muted/60"
            />
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-3">
          {items.length === 0 ? (
            <div className="rounded-md border bg-aw-bg/60 p-5 text-center text-[14px] text-aw-muted">
              <p className="text-aw-fg font-medium">No saved reports yet</p>
              <p className="mt-1 text-[13px]">
                Reports save locally in IndexedDB so you can reopen or export them to PDF anytime without using API credits.
              </p>
            </div>
          ) : (
            <ul className="space-y-2">
              {items.map((r) => (
                <li key={r.id}>
                  <Link
                    href={`/awra/workspace?id=${encodeURIComponent(r.id)}`}
                    onClick={() => setSidebarOpen(false)}
                    className="group block rounded-md border bg-aw-bg/65 p-3 transition-colors hover:border-aw-muted hover:bg-aw-elevated/60"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="flex items-center gap-2 font-medium text-[15px] leading-snug text-aw-fg group-hover:text-aw-accent">
                        <FileText size={16} className="shrink-0 text-aw-muted group-hover:text-aw-accent" />
                        <span className="line-clamp-2">{r.title}</span>
                      </span>
                      <ExternalLink size={15} className="mt-0.5 shrink-0 text-aw-muted opacity-0 transition-opacity group-hover:opacity-100" />
                    </div>
                    <p className="mt-1.5 font-aw-mono text-[12px] text-aw-muted">
                      {r.primaryDomain} · {r.modeLabel} · {r.sourceCount} sources · {r.updatedAt.slice(0, 10)}
                    </p>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="flex shrink-0 items-center justify-between gap-2 border-t p-3 text-[14px]">
          <Link
            href="/awra/saved"
            onClick={() => setSidebarOpen(false)}
            className="flex h-9 flex-1 items-center justify-center gap-1.5 rounded-md border bg-aw-bg px-3 hover:bg-aw-elevated"
          >
            <BookmarkCheck size={16} />
            <span>All Saved Reports</span>
          </Link>
          <Link
            href="/awra"
            onClick={() => setSidebarOpen(false)}
            className="flex h-9 items-center justify-center gap-1.5 rounded-md bg-aw-accent px-3.5 font-medium text-white hover:brightness-110"
          >
            <Plus size={16} />
            <span>New</span>
          </Link>
        </div>
      </aside>
    </>
  );
}
