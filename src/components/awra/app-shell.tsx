"use client";
import { BookmarkCheck, ExternalLink, FileText, History, PanelLeft, Plus, Search, Settings2, X } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { listSavedReports, type SavedReport } from "@/lib/awra/storage";
import { useAwraShell } from "./awra-root";
import { ThemeToggle } from "./theme-toggle";
import { Wordmark } from "./wordmark";

/**
 * Top bar with left-sidebar toggle + prominent AWRA wordmark (left),
 * compact horizontally centered navigation pill (center), and theme control (right).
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
      active
        ? "bg-aw-elevated text-aw-fg shadow-xs ring-1 ring-aw-accent/30"
        : "text-aw-muted hover:bg-aw-elevated/60 hover:text-aw-fg"
    }`;

  return (
    <header className="relative z-30 mx-auto grid w-full max-w-[1380px] grid-cols-[auto_1fr_auto] items-center gap-3 px-4 pt-3.5 pb-2 sm:px-6">
      {/* Left: Collapsible left-sidebar toggle + Prominent AWRA wordmark */}
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => setSidebarOpen((v) => !v)}
          aria-label="Toggle navigation sidebar"
          aria-expanded={sidebarOpen}
          title="Toggle navigation sidebar"
          className={`flex h-9 w-9 items-center justify-center rounded-md border bg-aw-surface/85 backdrop-blur-sm transition-colors hover:bg-aw-elevated ${
            sidebarOpen ? "border-aw-accent/60 text-aw-fg" : "text-aw-muted hover:text-aw-fg"
          }`}
        >
          <PanelLeft size={19} />
        </button>
        <Wordmark />
      </div>

      {/* Center: Compact horizontally centered navigation pill */}
      <nav
        aria-label="Main navigation"
        className="col-span-3 row-start-2 mx-auto flex w-full items-center justify-center md:col-span-1 md:col-start-2 md:row-start-1 md:w-auto"
      >
        <div className="inline-flex flex-wrap items-center justify-center gap-1 rounded-lg border bg-aw-surface/90 p-1 backdrop-blur-md shadow-xs">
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

      {/* Right: Theme toggle & optional extra actions */}
      <div className="col-start-3 row-start-1 flex items-center justify-end gap-1.5">
        {rightExtra}
        <ThemeToggle />
      </div>
    </header>
  );
}

/** Single collapsible left-side application sidebar with primary navigation & local Saved Reports quick access. */
export function AppLeftSidebar() {
  const pathname = usePathname() || "/awra";
  const { sidebarOpen, setSidebarOpen } = useAwraShell();
  const [items, setItems] = useState<SavedReport[]>([]);
  const [query, setQuery] = useState("");

  useEffect(() => {
    if (!sidebarOpen) return;
    listSavedReports({ query }).then(setItems);
  }, [sidebarOpen, query, pathname]);

  useEffect(() => {
    if (!sidebarOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSidebarOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [sidebarOpen, setSidebarOpen]);

  if (!sidebarOpen) return null;

  const isHome = pathname === "/" || pathname === "/awra";
  const isSaved = pathname.startsWith("/awra/saved");
  const isHistory = pathname.startsWith("/awra/history");
  const isSettings = pathname.startsWith("/awra/settings");

  const navItem = (active: boolean) =>
    `flex h-10 items-center gap-2.5 rounded-md px-3 text-[15px] font-medium transition-colors ${
      active
        ? "bg-aw-elevated text-aw-fg border-l-2 border-aw-accent"
        : "text-aw-muted hover:bg-aw-elevated/60 hover:text-aw-fg"
    }`;

  return (
    <>
      <div
        className="fixed inset-0 z-30 bg-black/35 lg:hidden"
        onClick={() => setSidebarOpen(false)}
        aria-hidden="true"
      />
      <aside
        aria-label="Application navigation sidebar"
        className="fixed left-0 top-0 z-40 flex h-screen w-full max-w-[320px] flex-col border-r bg-aw-surface/96 backdrop-blur-md shadow-2xl"
      >
        <div className="flex h-14 shrink-0 items-center justify-between border-b px-4">
          <Wordmark compact />
          <button
            type="button"
            onClick={() => setSidebarOpen(false)}
            aria-label="Collapse navigation sidebar"
            className="flex h-8 w-8 items-center justify-center rounded-md text-aw-muted hover:bg-aw-elevated hover:text-aw-fg"
          >
            <X size={18} />
          </button>
        </div>

        {/* Primary Application Navigation */}
        <nav aria-label="Sidebar navigation" className="space-y-1 border-b p-3">
          <Link href="/awra" onClick={() => setSidebarOpen(false)} className={navItem(isHome)}>
            <Plus size={18} className={isHome ? "text-aw-accent" : ""} />
            <span>New Research</span>
          </Link>
          <Link href="/awra/saved" onClick={() => setSidebarOpen(false)} className={navItem(isSaved)}>
            <BookmarkCheck size={18} className={isSaved ? "text-aw-accent" : ""} />
            <span>Saved Reports</span>
            {items.length > 0 && !query && (
              <span className="ml-auto rounded bg-aw-bg px-1.5 py-0.5 font-aw-mono text-[12px] text-aw-muted">
                {items.length}
              </span>
            )}
          </Link>
          <Link href="/awra/history" onClick={() => setSidebarOpen(false)} className={navItem(isHistory)}>
            <History size={18} className={isHistory ? "text-aw-accent" : ""} />
            <span>History</span>
          </Link>
          <Link href="/awra/settings" onClick={() => setSidebarOpen(false)} className={navItem(isSettings)}>
            <Settings2 size={18} className={isSettings ? "text-aw-accent" : ""} />
            <span>Settings</span>
          </Link>
        </nav>

        {/* Quick Local Saved Reports Search */}
        <div className="border-b p-3">
          <div className="flex h-9 items-center gap-2 rounded-md border bg-aw-bg px-3">
            <Search size={16} className="shrink-0 text-aw-muted" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter saved reports…"
              aria-label="Filter saved reports"
              className="w-full bg-transparent text-[14px] outline-none placeholder:text-aw-muted/60"
            />
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-3">
          {items.length === 0 ? (
            <div className="rounded-md border bg-aw-bg/60 p-4 text-center text-[13px] text-aw-muted">
              <p className="font-medium text-aw-fg">No saved reports yet</p>
              <p className="mt-1">Reports save locally in IndexedDB for offline reopening and PDF export.</p>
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
                      <span className="flex items-center gap-2 text-[14px] font-medium leading-snug text-aw-fg group-hover:text-aw-accent">
                        <FileText size={16} className="shrink-0 text-aw-muted group-hover:text-aw-accent" />
                        <span className="line-clamp-2">{r.title}</span>
                      </span>
                      <ExternalLink size={14} className="mt-0.5 shrink-0 text-aw-muted opacity-0 transition-opacity group-hover:opacity-100" />
                    </div>
                    <p className="mt-1.5 font-aw-mono text-[12px] text-aw-muted">
                      {r.primaryDomain} · {r.sourceCount} sources · {r.updatedAt.slice(0, 10)}
                    </p>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      </aside>
    </>
  );
}
