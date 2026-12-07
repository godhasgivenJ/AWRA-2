"use client";
import { Menu as MenuIcon, X } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { ScrollProgressBar } from "./scroll-motion";
import { ThemeToggle } from "./theme-toggle";
import { Wordmark } from "./wordmark";

/**
 * Clean three-part editorial navigation layout:
 * LEFT: Plain AWRA wordmark
 * CENTER: Research · Saved Reports · History
 * RIGHT: Settings · Theme toggle (plus restrained mobile menu toggle on small screens)
 */
export function AppHeader({ rightExtra }: { rightExtra?: React.ReactNode }) {
  const pathname = usePathname() || "/awra";
  const [mobileOpen, setMobileOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 18);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- close mobile menu on navigation
    setMobileOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!mobileOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMobileOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mobileOpen]);

  const isHome = pathname === "/" || pathname === "/awra";
  const isSaved = pathname.startsWith("/awra/saved");
  const isHistory = pathname.startsWith("/awra/history");
  const isSettings = pathname.startsWith("/awra/settings");

  const navLink = (active: boolean) =>
    `relative py-1 text-[clamp(16px,1.25vw,18px)] transition-colors ${
      active
        ? "font-medium text-aw-fg after:absolute after:inset-x-0 after:-bottom-0.5 after:h-px after:bg-aw-fg/65"
        : "font-normal text-aw-muted hover:text-aw-fg"
    }`;

  return (
    <header
      className={`aw-enter-nav sticky top-0 z-30 w-full transition-[background-color,border-color,backdrop-filter] duration-300 ${
        scrolled
          ? "border-b border-aw-border/65 bg-aw-bg/82 backdrop-blur-md"
          : "border-b border-transparent bg-transparent"
      }`}
    >
      <div className="mx-auto grid h-[76px] w-full max-w-[1160px] grid-cols-[1fr_auto] items-center px-6 sm:px-10 md:grid-cols-[1fr_auto_1fr]">
        {/* LEFT: Plain AWRA wordmark */}
        <div className="flex items-center justify-self-start">
          <Wordmark />
        </div>

        {/* CENTER: Plain text primary navigation */}
        <nav aria-label="Main navigation" className="hidden items-center gap-8 md:flex">
          <Link href={isHome ? "/awra" : "/awra?new=1"} aria-current={isHome ? "page" : undefined} className={navLink(isHome)}>
            Research
          </Link>
          <Link href="/awra/saved" aria-current={isSaved ? "page" : undefined} className={navLink(isSaved)}>
            Saved Reports
          </Link>
          <Link href="/awra/history" aria-current={isHistory ? "page" : undefined} className={navLink(isHistory)}>
            History
          </Link>
        </nav>

        {/* RIGHT: Settings & Theme toggle */}
        <div className="flex items-center justify-end gap-4 justify-self-end sm:gap-5">
          {rightExtra}
          <Link
            href="/awra/settings"
            aria-current={isSettings ? "page" : undefined}
            className={`hidden md:inline-block ${navLink(isSettings)}`}
          >
            Settings
          </Link>
          <ThemeToggle />
          <button
            type="button"
            onClick={() => setMobileOpen((v) => !v)}
            aria-label={mobileOpen ? "Close navigation menu" : "Open navigation menu"}
            aria-expanded={mobileOpen}
            className="flex h-9 w-9 items-center justify-center rounded-md text-aw-muted transition-colors hover:bg-aw-elevated/70 hover:text-aw-fg md:hidden"
          >
            {mobileOpen ? <X size={19} strokeWidth={1.75} /> : <MenuIcon size={19} strokeWidth={1.75} />}
          </button>
        </div>
      </div>

      {/* Restrained mobile dropdown navigation */}
      {mobileOpen && (
        <nav
          aria-label="Mobile navigation"
          className="mx-6 mb-2 rounded-lg border border-aw-border/80 bg-aw-surface/95 p-2 backdrop-blur-md md:hidden"
        >
          <div className="flex flex-col">
            <Link
              href={isHome ? "/awra" : "/awra?new=1"}
              onClick={() => setMobileOpen(false)}
              className={`rounded-md px-3 py-2.5 text-[15px] ${isHome ? "font-medium text-aw-fg" : "text-aw-muted hover:text-aw-fg"}`}
            >
              Research
            </Link>
            <Link
              href="/awra/saved"
              onClick={() => setMobileOpen(false)}
              className={`rounded-md px-3 py-2.5 text-[15px] ${isSaved ? "font-medium text-aw-fg" : "text-aw-muted hover:text-aw-fg"}`}
            >
              Saved Reports
            </Link>
            <Link
              href="/awra/history"
              onClick={() => setMobileOpen(false)}
              className={`rounded-md px-3 py-2.5 text-[15px] ${isHistory ? "font-medium text-aw-fg" : "text-aw-muted hover:text-aw-fg"}`}
            >
              History
            </Link>
            <Link
              href="/awra/settings"
              onClick={() => setMobileOpen(false)}
              className={`rounded-md px-3 py-2.5 text-[15px] ${isSettings ? "font-medium text-aw-fg" : "text-aw-muted hover:text-aw-fg"}`}
            >
              Settings
            </Link>
          </div>
        </nav>
      )}
      <ScrollProgressBar />
    </header>
  );
}
