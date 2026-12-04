"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlignLeft, ArrowRight, ArrowUp, BookMarked, FileText, Gauge, Link2, Plus, Settings2, ShieldCheck, Telescope, X } from "lucide-react";
import { CITATION_STYLES, DEPTHS, MODES } from "@/lib/awra/mock";
import { modeByLabel, modeDef } from "@/lib/awra/modes";
import type { ReportLengthId } from "@/lib/awra/schema";
import { LANGUAGES, loadSettings, REPORT_LENGTH_LABELS, saveSettings, TONES } from "@/lib/awra/settings";
import { listSavedReports, type SavedReport } from "@/lib/awra/storage";
import { AppHeader, AppRightSidebar } from "./app-shell";
import { Menu } from "./menu";
import { ProviderStatus } from "./provider-status";
import { Reveal } from "./reveal";

const URL_RE = /^(https?:\/\/)?([\w-]+\.)+[a-z]{2,}(\/\S*)?$/i;

function lengthLabelToId(l: string): ReportLengthId {
  const low = l.toLowerCase();
  if (low === "concise" || low === "detailed" || low === "comprehensive" || low === "custom") return low;
  return "standard";
}

function lengthIdToLabel(id: ReportLengthId): (typeof REPORT_LENGTH_LABELS)[number] {
  return (id[0].toUpperCase() + id.slice(1)) as (typeof REPORT_LENGTH_LABELS)[number];
}

export function Home() {
  const router = useRouter();
  const [url, setUrl] = useState("");
  const [extraUrls, setExtraUrls] = useState<string[]>([]);
  const [question, setQuestion] = useState("");
  const [mode, setMode] = useState<string>("Website Summary");
  const [depth, setDepth] = useState<(typeof DEPTHS)[number]>("Standard");
  const [cite, setCite] = useState<(typeof CITATION_STYLES)[number]>("Key claims cited");
  const [lengthLabel, setLengthLabel] = useState<(typeof REPORT_LENGTH_LABELS)[number]>("Standard");
  const [customLength, setCustomLength] = useState<string>("1200 words");
  const [language, setLanguage] = useState<string>("English");
  const [tone, setTone] = useState<string>("Neutral");
  const [adv, setAdv] = useState(false);
  const [ext, setExt] = useState(true);
  const [pdf, setPdf] = useState(true);
  const [mock, setMock] = useState(false);
  const [error, setError] = useState("");
  const [recent, setRecent] = useState<SavedReport[] | null>(null);
  const urlRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const s = loadSettings();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- hydrate local user settings after mount
    setMode(modeDef(s.defaultMode).label);
    setDepth((s.defaultDepth[0].toUpperCase() + s.defaultDepth.slice(1)) as (typeof DEPTHS)[number]);
    setCite(s.defaultCitation === "full" ? "Fully cited" : s.defaultCitation === "list" ? "Source list only" : "Key claims cited");
    setLengthLabel(lengthIdToLabel(s.defaultLength));
    setCustomLength(s.defaultCustomLength || "1200 words");
    setLanguage(s.defaultLanguage);
    setTone(s.defaultTone);
    listSavedReports().then((list) => setRecent(list.slice(0, 6)));
  }, []);

  function onLengthChange(next: (typeof REPORT_LENGTH_LABELS)[number]) {
    setLengthLabel(next);
    saveSettings({ defaultLength: lengthLabelToId(next) });
  }

  function onCustomLengthChange(val: string) {
    setCustomLength(val);
    saveSettings({ defaultCustomLength: val });
  }

  function addExtraUrl() {
    if (extraUrls.length >= 2) return;
    setExtraUrls((prev) => [...prev, ""]);
  }

  function updateExtraUrl(idx: number, val: string) {
    setExtraUrls((prev) => prev.map((u, i) => (i === idx ? val : u)));
  }

  function removeExtraUrl(idx: number) {
    setExtraUrls((prev) => prev.filter((_, i) => i !== idx));
  }

  function start() {
    if (!url.trim()) {
      setError("Enter a primary website URL to research.");
      urlRef.current?.focus();
      return;
    }
    if (!URL_RE.test(url.trim())) {
      setError("That doesn't look like a valid website URL.");
      urlRef.current?.focus();
      return;
    }
    const extras = extraUrls.map((u) => u.trim()).filter(Boolean);
    if (extras.some((u) => !URL_RE.test(u))) {
      setError("One of the additional URLs doesn't look valid.");
      return;
    }
    setError("");
    const cid = cite === "Fully cited" ? "full" : cite === "Source list only" ? "list" : "key";
    const lenId = lengthLabelToId(lengthLabel);
    const p = new URLSearchParams({
      url: url.trim(),
      q: question,
      mode: modeByLabel(mode)?.id ?? "website_summary",
      depth: depth.toLowerCase(),
      cite: cid,
      len: lenId,
      ext: ext ? "1" : "0",
      pdf: pdf ? "1" : "0",
      lang: language,
      tone,
    });
    if (lenId === "custom" && customLength.trim()) {
      p.set("clen", customLength.trim());
    }
    if (mock) p.set("mock", "1");
    if (extras.length) p.set("x", extras.join(","));
    router.push(`/awra/workspace?${p}`);
  }

  return (
    <div className="flex min-h-screen flex-col">
      <AppHeader />
      <AppRightSidebar />

      <main className="mx-auto flex w-full max-w-[1040px] flex-1 flex-col px-4 pt-10 pb-20 sm:px-6 sm:pt-16">
        <Reveal>
          <div className="max-w-3xl">
            <p className="mb-3 inline-flex items-center gap-2 rounded-md border bg-aw-surface/80 px-3 py-1 font-aw-mono text-[13px] text-aw-muted backdrop-blur-sm">
              <ShieldCheck size={15} className="text-aw-accent" />
              <span>Evidence-grounded website intelligence · Citation-verified reports</span>
            </p>
            <h1 className="text-balance text-[40px] font-medium leading-[1.06] tracking-[-0.038em] sm:text-[54px] lg:text-[60px]">
              Research anything.<br />
              <span className="text-aw-muted">Understand everything.</span>
            </h1>
            <p className="mt-4 max-w-2xl text-[18px] leading-relaxed text-aw-muted sm:text-[22px] lg:text-[23px]">
              Extract structured facts, verify conflicting claims across primary and independent sources, and export publication-grade research briefs.
            </p>
          </div>
        </Reveal>

        <Reveal className="relative z-20 mt-9">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              start();
            }}
            className="rounded-xl border bg-aw-surface/92 shadow-2xl shadow-black/25 backdrop-blur-md transition-colors focus-within:border-aw-muted"
          >
            {/* Primary URL bar + Add URL action */}
            <div className="flex flex-wrap items-center gap-3 border-b px-4 py-2.5 sm:px-5">
              <Link2 size={20} className="shrink-0 text-aw-accent" />
              <input
                ref={urlRef}
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                aria-label="Website URL"
                aria-invalid={!!error}
                placeholder="https://example.com"
                spellCheck={false}
                className="h-11 min-w-[200px] flex-1 bg-transparent font-aw-mono text-[17px] text-aw-fg outline-none placeholder:text-aw-muted/55"
              />
              {extraUrls.length < 2 && (
                <button
                  type="button"
                  onClick={addExtraUrl}
                  className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-md border bg-aw-bg/80 px-3 text-[14px] font-medium text-aw-muted transition-colors hover:border-aw-muted hover:bg-aw-elevated hover:text-aw-fg"
                >
                  <Plus size={16} />
                  <span>Add URL</span>
                </button>
              )}
            </div>

            {/* Compact editable rows for additional URLs */}
            {extraUrls.map((u, idx) => (
              <div key={idx} className="flex items-center gap-3 border-b bg-aw-bg/35 px-4 py-2 sm:px-5">
                <span className="w-14 shrink-0 font-aw-mono text-[12px] uppercase tracking-wider text-aw-muted">
                  URL {idx + 2}
                </span>
                <input
                  value={u}
                  onChange={(e) => updateExtraUrl(idx, e.target.value)}
                  aria-label={`Additional website URL ${idx + 2}`}
                  placeholder="https://competitor-or-secondary.com"
                  spellCheck={false}
                  className="h-9 min-w-0 flex-1 bg-transparent font-aw-mono text-[16px] text-aw-fg outline-none placeholder:text-aw-muted/55"
                />
                <button
                  type="button"
                  onClick={() => removeExtraUrl(idx)}
                  aria-label={`Remove URL ${idx + 2}`}
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-aw-muted transition-colors hover:bg-aw-elevated hover:text-aw-fg"
                >
                  <X size={17} />
                </button>
              </div>
            ))}

            {/* Prominent research instruction textarea */}
            <div className="px-4 pt-4 pb-2 sm:px-5">
              <textarea
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                rows={4}
                aria-label="Research instructions"
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) start();
                }}
                placeholder="What do you want to know?"
                className="block min-h-[118px] w-full resize-y bg-transparent text-[17px] leading-relaxed text-aw-fg outline-none placeholder:text-aw-muted/65"
              />
              <p className="mt-1 text-[13px] text-aw-muted">
                Optional — tell AWRA what you want to investigate or focus on.
              </p>
            </div>

            {/* Research controls toolbar */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-t bg-aw-bg/30 px-4 py-3 sm:px-5">
              <div className="flex flex-wrap items-center gap-2">
                <Menu
                  icon={<Telescope size={19} />}
                  label="Research mode"
                  shortLabel="Mode"
                  value={mode}
                  options={MODES}
                  onChange={(next) => {
                    setMode(next);
                    const m = modeByLabel(next);
                    if (m) saveSettings({ defaultMode: m.id });
                    if ((next === "Website Comparison" || next === "Competitor Research") && extraUrls.length === 0) {
                      setExtraUrls([""]);
                    }
                  }}
                />
                <Menu
                  icon={<Gauge size={19} />}
                  label="Research depth (evidence budget)"
                  shortLabel="Depth"
                  value={depth}
                  options={DEPTHS}
                  onChange={(next) => {
                    setDepth(next);
                    saveSettings({ defaultDepth: next.toLowerCase() as "quick" | "standard" | "deep" });
                  }}
                />
                <Menu
                  icon={<AlignLeft size={19} />}
                  label="Report length (written detail)"
                  shortLabel="Length"
                  value={lengthLabel}
                  options={REPORT_LENGTH_LABELS}
                  onChange={onLengthChange}
                />
                {lengthLabel === "Custom" && (
                  <input
                    value={customLength}
                    onChange={(e) => onCustomLengthChange(e.target.value)}
                    aria-label="Custom report length target"
                    placeholder="e.g. 1500 words or 5 pages"
                    maxLength={50}
                    className="h-10 w-44 rounded-md border bg-aw-bg px-3 font-aw-mono text-[14px] text-aw-fg outline-none focus:border-aw-muted"
                  />
                )}
                <Menu
                  icon={<BookMarked size={19} />}
                  label="Citation level"
                  shortLabel="Citations"
                  value={cite}
                  options={CITATION_STYLES}
                  onChange={(next) => {
                    setCite(next);
                    saveSettings({
                      defaultCitation: next === "Fully cited" ? "full" : next === "Source list only" ? "list" : "key",
                    });
                  }}
                />
                <button
                  type="button"
                  onClick={() => setAdv((a) => !a)}
                  aria-label="Advanced preferences"
                  aria-expanded={adv}
                  className={`flex h-10 items-center gap-2 rounded-md border px-3 text-[15px] transition-colors ${
                    adv
                      ? "border-aw-muted bg-aw-elevated text-aw-fg"
                      : "border-aw-border/80 bg-aw-bg/70 text-aw-muted hover:border-aw-muted hover:bg-aw-elevated hover:text-aw-fg"
                  }`}
                >
                  <Settings2 size={19} />
                  <span>Advanced</span>
                </button>
              </div>

              <button
                type="submit"
                aria-label="Start Research"
                title="Start Research (⌘↵)"
                className="inline-flex h-11 items-center gap-2 rounded-md bg-aw-accent px-5 text-[16px] font-medium text-white shadow-sm transition-all hover:brightness-110"
              >
                <span>Start Research</span>
                <ArrowUp size={20} />
              </button>
            </div>

            {adv && (
              <div className="grid gap-4 border-t bg-aw-bg/45 px-5 py-4 text-[14px] text-aw-muted sm:grid-cols-2">
                <label className="flex items-center justify-between gap-3">
                  <span>Output language</span>
                  <select
                    value={language}
                    onChange={(e) => {
                      setLanguage(e.target.value);
                      saveSettings({ defaultLanguage: e.target.value as (typeof LANGUAGES)[number] });
                    }}
                    className="h-9 rounded-md border bg-aw-elevated px-3 text-[14px] text-aw-fg"
                  >
                    {LANGUAGES.map((l) => (
                      <option key={l}>{l}</option>
                    ))}
                  </select>
                </label>
                <label className="flex items-center justify-between gap-3">
                  <span>Writing tone</span>
                  <select
                    value={tone}
                    onChange={(e) => {
                      setTone(e.target.value);
                      saveSettings({ defaultTone: e.target.value as (typeof TONES)[number] });
                    }}
                    className="h-9 rounded-md border bg-aw-elevated px-3 text-[14px] text-aw-fg"
                  >
                    {TONES.map((t) => (
                      <option key={t}>{t}</option>
                    ))}
                  </select>
                </label>
                <label className="flex items-center justify-between gap-3">
                  <span>External web search</span>
                  <input
                    type="checkbox"
                    checked={ext}
                    onChange={(e) => setExt(e.target.checked)}
                    className="h-4 w-4 accent-[#f54e00]"
                  />
                </label>
                <label className="flex items-center justify-between gap-3">
                  <span>Discover public PDFs</span>
                  <input
                    type="checkbox"
                    checked={pdf}
                    onChange={(e) => setPdf(e.target.checked)}
                    className="h-4 w-4 accent-[#f54e00]"
                  />
                </label>
                <label className="flex items-center justify-between gap-3 sm:col-span-2">
                  <span>Development mock mode (sample data, zero external API calls)</span>
                  <input
                    type="checkbox"
                    checked={mock}
                    onChange={(e) => setMock(e.target.checked)}
                    className="h-4 w-4 accent-[#f54e00]"
                  />
                </label>
                <ProviderStatus />
              </div>
            )}
          </form>
          {error && (
            <p role="alert" className="mt-3 rounded-md border border-aw-accent/60 bg-aw-surface/90 px-4 py-2.5 text-[15px] text-aw-accent">
              {error}
            </p>
          )}
        </Reveal>

        {/* Recent local reports + workflow overview */}
        <Reveal className="mt-14">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-[22px] font-medium tracking-[-0.02em]">Recent saved reports</h2>
            <Link href="/awra/saved" className="inline-flex items-center gap-1.5 text-[15px] text-aw-muted transition-colors hover:text-aw-fg">
              <span>Open Saved Reports</span>
              <ArrowRight size={16} />
            </Link>
          </div>
          {recent && recent.length > 0 ? (
            <ul className="grid gap-3 sm:grid-cols-2">
              {recent.map((r) => (
                <li key={r.id}>
                  <Link
                    href={`/awra/workspace?id=${encodeURIComponent(r.id)}`}
                    className="group flex h-full flex-col justify-between rounded-lg border bg-aw-surface/88 p-4 backdrop-blur-sm transition-colors hover:border-aw-muted hover:bg-aw-elevated/80"
                  >
                    <div className="flex items-start gap-2.5">
                      <FileText size={19} className="mt-0.5 shrink-0 text-aw-muted group-hover:text-aw-accent" />
                      <span className="line-clamp-2 text-[17px] font-medium leading-snug text-aw-fg">
                        {r.title}
                      </span>
                    </div>
                    <div className="mt-3 flex items-center justify-between font-aw-mono text-[13px] text-aw-muted">
                      <span className="truncate">{r.primaryDomain} · {r.modeLabel}</span>
                      <span className="shrink-0">{r.updatedAt.slice(0, 10)}</span>
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border bg-aw-surface/88 px-5 py-5 text-[15px] text-aw-muted backdrop-blur-sm">
              <span>
                No saved reports in this browser yet. Completed reports save locally in IndexedDB with zero cloud uploads.
              </span>
              <Link
                href="/awra/workspace?mock=1"
                className="inline-flex h-9 items-center gap-1.5 rounded-md border bg-aw-bg px-3.5 text-[14px] font-medium text-aw-fg transition-colors hover:border-aw-muted hover:bg-aw-elevated"
              >
                <span>Open Sample Workspace</span>
                <ArrowRight size={16} />
              </Link>
            </div>
          )}
        </Reveal>
      </main>
    </div>
  );
}
