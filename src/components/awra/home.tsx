"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowUp, BookMarked, FileText, Gauge, Link2, Settings2, Telescope } from "lucide-react";
import { CITATION_STYLES, DEPTHS, MODES } from "@/lib/awra/mock";
import { modeByLabel, modeDef } from "@/lib/awra/modes";
import { LANGUAGES, loadSettings } from "@/lib/awra/settings";
import { listSavedReports, type SavedReport } from "@/lib/awra/storage";
import { Menu } from "./menu";
import { ThemeToggle } from "./theme-toggle";
import { Wordmark } from "./wordmark";
import { ProviderStatus } from "./provider-status";

const URL_RE = /^(https?:\/\/)?([\w-]+\.)+[a-z]{2,}(\/\S*)?$/i;

export function Home() {
  const router = useRouter();
  const [url, setUrl] = useState("");
  const [question, setQuestion] = useState("");
  const [mode, setMode] = useState<string>("Website Summary");
  const [depth, setDepth] = useState<(typeof DEPTHS)[number]>("Standard");
  const [cite, setCite] = useState<(typeof CITATION_STYLES)[number]>("Key claims cited");
  const [language, setLanguage] = useState<string>("English");
  const [tone, setTone] = useState<string>("Neutral");
  const [adv, setAdv] = useState(false);
  const [ext, setExt] = useState(true);
  const [pdf, setPdf] = useState(true);
  const [mock, setMock] = useState(false);
  const [compare, setCompare] = useState("");
  const [error, setError] = useState("");
  const [recent, setRecent] = useState<SavedReport[] | null>(null);
  const urlRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const s = loadSettings();
    setMode(modeDef(s.defaultMode).label);
    setDepth((s.defaultDepth[0].toUpperCase() + s.defaultDepth.slice(1)) as (typeof DEPTHS)[number]);
    setCite(s.defaultCitation === "full" ? "Fully cited" : s.defaultCitation === "list" ? "Source list only" : "Key claims cited");
    setLanguage(s.defaultLanguage);
    setTone(s.defaultTone);
    listSavedReports().then((list) => setRecent(list.slice(0, 6)));
  }, []);

  function start() {
    if (!url.trim()) { setError("Enter a website URL to research."); urlRef.current?.focus(); return; }
    if (!URL_RE.test(url.trim())) { setError("That doesn't look like a valid URL."); urlRef.current?.focus(); return; }
    const extras = compare.trim() ? compare.trim().split(/[\s,]+/).filter(Boolean) : [];
    if (extras.length > 2) { setError("Enter at most 2 comparison URLs."); return; }
    if (extras.some((u) => !URL_RE.test(u))) { setError("One of the comparison URLs doesn't look valid."); return; }
    setError("");
    const cid = cite === "Fully cited" ? "full" : cite === "Source list only" ? "list" : "key";
    const p = new URLSearchParams({
      url: url.trim(),
      q: question,
      mode: modeByLabel(mode)?.id ?? "website_summary",
      depth: depth.toLowerCase(),
      cite: cid,
      ext: ext ? "1" : "0",
      pdf: pdf ? "1" : "0",
      lang: language,
      tone,
    });
    if (mock) p.set("mock", "1");
    if (extras.length) p.set("x", extras.join(","));
    router.push(`/awra/workspace?${p}`);
  }

  return (
    <div className="flex min-h-screen flex-col">
      <header className="flex h-12 items-center justify-between border-b px-4">
        <Wordmark />
        <nav className="flex items-center gap-1 text-xs text-aw-muted">
          <Link href="/awra/history" className="rounded px-2 py-1 hover:bg-aw-elevated hover:text-aw-fg">History</Link>
          <Link href="/awra/workspace" className="rounded px-2 py-1 hover:bg-aw-elevated hover:text-aw-fg">Workspace</Link>
          <Link href="/awra/settings" className="rounded px-2 py-1 hover:bg-aw-elevated hover:text-aw-fg">Settings</Link>
          <ThemeToggle />
        </nav>
      </header>

      <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col px-4 pt-[14vh] pb-16">
        <h1 className="text-balance text-4xl font-medium leading-[1.1] tracking-[-0.035em] sm:text-5xl">
          Research anything.<br /><span className="text-aw-muted">Understand everything.</span>
        </h1>

        <form onSubmit={(e) => { e.preventDefault(); start(); }}
          className="mt-10 rounded-lg border bg-aw-surface focus-within:border-aw-muted">
          <div className="flex items-center gap-2 border-b px-3">
            <Link2 size={14} className="shrink-0 text-aw-muted" />
            <input ref={urlRef} value={url} onChange={(e) => setUrl(e.target.value)} aria-label="Website URL"
              aria-invalid={!!error} placeholder="https://example.com" spellCheck={false}
              className="h-10 w-full bg-transparent font-aw-mono text-[13px] outline-none placeholder:text-aw-muted/60" />
          </div>
          {(mode === "Website Comparison" || mode === "Competitor Research") && (
            <div className="flex items-center gap-2 border-b px-3">
              <span className="shrink-0 text-[11px] text-aw-muted">Compare:</span>
              <input value={compare} onChange={(e) => setCompare(e.target.value)} aria-label="Comparison URLs"
                placeholder="competitor.com, other.com (up to 2 URLs)" spellCheck={false}
                className="h-9 w-full bg-transparent font-aw-mono text-xs outline-none placeholder:text-aw-muted/60" />
            </div>
          )}
          <textarea value={question} onChange={(e) => setQuestion(e.target.value)} rows={3}
            aria-label="Research question"
            onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) start(); }}
            placeholder="What do you want to know? (optional)"
            className="block w-full resize-none bg-transparent px-3 py-3 text-sm outline-none placeholder:text-aw-muted/60" />
          <div className="flex items-center justify-between px-1.5 pb-1.5">
            <div className="flex flex-wrap items-center">
              <Menu icon={<Telescope size={13} />} label="Research mode" value={mode} options={MODES} onChange={setMode} />
              <Menu icon={<Gauge size={13} />} label="Depth" value={depth} options={DEPTHS} onChange={setDepth} />
              <Menu icon={<BookMarked size={13} />} label="Citations" value={cite} options={CITATION_STYLES} onChange={setCite} />
              <button type="button" onClick={() => setAdv((a) => !a)} aria-label="Advanced preferences" aria-expanded={adv}
                className={`flex h-7 w-7 items-center justify-center rounded hover:bg-aw-elevated ${adv ? "text-aw-fg" : "text-aw-muted"}`}>
                <Settings2 size={14} />
              </button>
            </div>
            <button type="submit" aria-label="Start research" title="Start research (⌘↵)"
              className="flex h-7 w-7 items-center justify-center rounded bg-aw-accent text-white hover:brightness-110">
              <ArrowUp size={15} />
            </button>
          </div>
          {adv && (
            <div className="grid gap-3 border-t px-3 py-3 text-xs text-aw-muted sm:grid-cols-2">
              <label className="flex items-center justify-between gap-2">Output language
                <select value={language} onChange={(e) => setLanguage(e.target.value)} className="rounded border bg-aw-elevated px-2 py-1 text-aw-fg">
                  {LANGUAGES.map((l) => <option key={l}>{l}</option>)}
                </select>
              </label>
              <label className="flex items-center justify-between gap-2">External search
                <input type="checkbox" checked={ext} onChange={(e) => setExt(e.target.checked)} className="accent-[#f54e00]" />
              </label>
              <label className="flex items-center justify-between gap-2 sm:col-span-2">Compare with (up to 2 URLs)
                <input value={compare} onChange={(e) => setCompare(e.target.value)} placeholder="competitor.com, other.com" className="w-3/5 rounded border bg-aw-elevated px-2 py-1 text-aw-fg" />
              </label>
              <label className="flex items-center justify-between gap-2">Include public PDFs
                <input type="checkbox" checked={pdf} onChange={(e) => setPdf(e.target.checked)} className="accent-[#f54e00]" />
              </label>
              <label className="flex items-center justify-between gap-2">Mock mode (no API calls)
                <input type="checkbox" checked={mock} onChange={(e) => setMock(e.target.checked)} className="accent-[#f54e00]" />
              </label>
              <ProviderStatus />
            </div>
          )}
        </form>
        {error && <p role="alert" className="mt-2 text-xs text-aw-accent">{error}</p>}

        <section className="mt-14">
          <div className="mb-2 flex items-center justify-between text-xs text-aw-muted">
            <h2 className="font-medium">Recent local reports</h2>
            <Link href="/awra/history" className="hover:text-aw-fg">View all history →</Link>
          </div>
          {recent && recent.length > 0 ? (
            <ul className="divide-y border-y">
              {recent.map((r) => (
                <li key={r.id}>
                  <Link href={`/awra/workspace?id=${encodeURIComponent(r.id)}`}
                    className="group flex items-center gap-3 px-1 py-2.5 hover:bg-aw-surface">
                    <FileText size={13} className="shrink-0 text-aw-muted" />
                    <span className="min-w-0 flex-1 truncate text-sm">{r.title}</span>
                    <span className="hidden font-aw-mono text-[11px] text-aw-muted sm:block">{r.primaryDomain}</span>
                    <span className="w-20 text-right font-aw-mono text-[11px] text-aw-muted">{r.updatedAt.slice(0, 10)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <div className="rounded border bg-aw-surface px-3 py-4 text-xs text-aw-muted">
              No saved reports in this browser yet. Completed reports save locally in IndexedDB, or open the{" "}
              <Link href="/awra/workspace?mock=1" className="text-aw-accent hover:underline">sample workspace</Link>.
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
