"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { AlignLeft, ArrowUp, BookMarked, Gauge, GitCompareArrows, Link2, Plus, RotateCcw, Settings2, ShieldCheck, Sparkles, Telescope, X } from "lucide-react";
import { clearResearchDraft, loadResearchDraft, saveResearchDraft } from "@/lib/awra/draft";
import { CITATION_STYLES, DEPTHS, MODES } from "@/lib/awra/mock";
import { detectProfileSuggestion, modeByLabel, modeDef, URL_RELATIONSHIP_OPTIONS } from "@/lib/awra/modes";
import type { DepthId, ModeId, ReportLengthId, UrlRelationshipId } from "@/lib/awra/schema";
import { LANGUAGES, loadSettings, REPORT_LENGTH_LABELS, saveSettings, TONES } from "@/lib/awra/settings";
import { AppHeader, AppLeftSidebar } from "./app-shell";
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
  const [urlRelationship, setUrlRelationship] = useState<UrlRelationshipId>("combined");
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
  const [submitted, setSubmitted] = useState(false);
  const [hydrated, setHydrated] = useState(false);
  const [hasDraft, setHasDraft] = useState(false);
  const urlRef = useRef<HTMLInputElement>(null);
  const navigatingRef = useRef(false);
  const clearedRef = useRef(false);

  useEffect(() => {
    const s = loadSettings();
    const draft = loadResearchDraft();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- hydrate local settings and persisted draft once on mount
    if (draft) {
      setUrl(draft.url);
      setExtraUrls(draft.extraUrls);
      setUrlRelationship(draft.urlRelationship);
      setQuestion(draft.question);
      setMode(modeDef(draft.mode)?.label ?? modeDef(s.defaultMode).label);
      setDepth((draft.depth[0].toUpperCase() + draft.depth.slice(1)) as (typeof DEPTHS)[number]);
      setCite(draft.citation === "full" ? "Fully cited" : draft.citation === "list" ? "Source list only" : "Key claims cited");
      setLengthLabel(lengthIdToLabel(draft.reportLength));
      setCustomLength(draft.customLength || s.defaultCustomLength || "1200 words");
      setLanguage(draft.language || s.defaultLanguage);
      setTone(draft.tone || s.defaultTone);
      setExt(draft.external);
      setPdf(draft.pdf);
      setHasDraft(Boolean(draft.url.trim() || draft.extraUrls.some((u) => u.trim()) || draft.question.trim()));
    } else {
      setMode(modeDef(s.defaultMode).label);
      setDepth((s.defaultDepth[0].toUpperCase() + s.defaultDepth.slice(1)) as (typeof DEPTHS)[number]);
      setCite(s.defaultCitation === "full" ? "Fully cited" : s.defaultCitation === "list" ? "Source list only" : "Key claims cited");
      setLengthLabel(lengthIdToLabel(s.defaultLength));
      setCustomLength(s.defaultCustomLength || "1200 words");
      setLanguage(s.defaultLanguage);
      setTone(s.defaultTone);
    }
    setHydrated(true);
  }, []);

  const currentModeId: ModeId = modeByLabel(mode)?.id ?? "website_summary";
  const currentCitationId: "list" | "key" | "full" =
    cite === "Fully cited" ? "full" : cite === "Source list only" ? "list" : "key";

  // Debounced persistence of research draft to localStorage (never clears on entering research plan)
  useEffect(() => {
    if (!hydrated) return;
    if (clearedRef.current) {
      clearedRef.current = false;
      return;
    }
    const anyInput = Boolean(url.trim() || extraUrls.some((u) => u.trim()) || question.trim());
    // eslint-disable-next-line react-hooks/set-state-in-effect -- sync draft badge indicator
    setHasDraft(anyInput);
    const timer = setTimeout(() => {
      if (!anyInput) return;
      saveResearchDraft({
        url,
        extraUrls,
        urlRelationship,
        question,
        mode: currentModeId,
        depth: depth.toLowerCase() as DepthId,
        reportLength: lengthLabelToId(lengthLabel),
        customLength,
        citation: currentCitationId,
        language,
        tone,
        external: ext,
        pdf,
      });
    }, 220);
    return () => clearTimeout(timer);
  }, [hydrated, url, extraUrls, urlRelationship, question, currentModeId, depth, lengthLabel, customLength, currentCitationId, language, tone, ext, pdf]);

  const profileSuggestion = useMemo(() => {
    const all = [url, ...extraUrls].map((u) => u.trim()).filter((u) => URL_RE.test(u));
    if (!all.length) return undefined;
    return detectProfileSuggestion(all, currentModeId);
  }, [url, extraUrls, currentModeId]);

  function onLengthChange(next: (typeof REPORT_LENGTH_LABELS)[number]) {
    setLengthLabel(next);
    saveSettings({ defaultLength: lengthLabelToId(next) });
  }

  function onCustomLengthChange(val: string) {
    setCustomLength(val);
    saveSettings({ defaultCustomLength: val });
  }

  function addExtraUrl() {
    if (extraUrls.length >= 4) return;
    setExtraUrls((prev) => [...prev, ""]);
  }

  function updateExtraUrl(idx: number, val: string) {
    setExtraUrls((prev) => prev.map((u, i) => (i === idx ? val : u)));
    if (error) setError("");
  }

  function removeExtraUrl(idx: number) {
    setExtraUrls((prev) => prev.filter((_, i) => i !== idx));
    if (error) setError("");
  }

  function resetDraft() {
    clearedRef.current = true;
    clearResearchDraft();
    const s = loadSettings();
    setUrl("");
    setExtraUrls([]);
    setUrlRelationship("combined");
    setQuestion("");
    setMode(modeDef(s.defaultMode).label);
    setDepth((s.defaultDepth[0].toUpperCase() + s.defaultDepth.slice(1)) as (typeof DEPTHS)[number]);
    setCite(s.defaultCitation === "full" ? "Fully cited" : s.defaultCitation === "list" ? "Source list only" : "Key claims cited");
    setLengthLabel(lengthIdToLabel(s.defaultLength));
    setCustomLength(s.defaultCustomLength || "1200 words");
    setLanguage(s.defaultLanguage);
    setTone(s.defaultTone);
    setExt(true);
    setPdf(true);
    setError("");
    setSubmitted(false);
    setHasDraft(false);
    urlRef.current?.focus();
  }

  function start() {
    if (navigatingRef.current) return;
    setSubmitted(true);
    if (!url.trim()) {
      setError("Enter a website URL to begin research.");
      urlRef.current?.focus();
      return;
    }
    if (!URL_RE.test(url.trim())) {
      setError("Enter a valid public website address (for example, https://example.com).");
      urlRef.current?.focus();
      return;
    }
    const extras = extraUrls.map((u) => u.trim()).filter(Boolean);
    if (extras.some((u) => !URL_RE.test(u))) {
      setError("One of the additional website URLs is not a valid address.");
      return;
    }
    setError("");
    navigatingRef.current = true;

    const cid = currentCitationId;
    const lenId = lengthLabelToId(lengthLabel);
    const activeRel: UrlRelationshipId = extras.length > 0 ? urlRelationship : "combined";

    // Persist draft immediately before entering the research plan step
    saveResearchDraft({
      url: url.trim(),
      extraUrls: extras,
      urlRelationship: activeRel,
      question,
      mode: currentModeId,
      depth: depth.toLowerCase() as DepthId,
      reportLength: lenId,
      customLength,
      citation: cid,
      language,
      tone,
      external: ext,
      pdf,
    });

    const p = new URLSearchParams({
      url: url.trim(),
      q: question,
      mode: currentModeId,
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
    if (extras.length) {
      p.set("x", extras.join(","));
      p.set("rel", activeRel);
    }
    router.push(`/awra/workspace?${p}`);
    setTimeout(() => {
      navigatingRef.current = false;
    }, 800);
  }

  function handleUrlInputKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter" && !e.nativeEvent.isComposing && !e.shiftKey) {
      e.preventDefault();
      start();
    }
  }

  return (
    <div className="flex min-h-screen flex-col">
      <AppHeader />
      <AppLeftSidebar />

      <main className="mx-auto flex w-full max-w-[1040px] flex-1 flex-col justify-center px-4 pt-12 pb-28 sm:px-6 sm:pt-20 sm:pb-36">
        <Reveal>
          <div className="max-w-3xl">
            <p className="mb-4 inline-flex items-center gap-2 rounded-md border bg-aw-surface/82 px-3 py-1 font-aw-mono text-[13px] text-aw-muted backdrop-blur-sm">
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

        <Reveal delayMs={80} className="relative z-20 mt-10">
          <form
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              start();
            }}
            className="rounded-xl border bg-aw-surface/92 shadow-2xl shadow-black/20 backdrop-blur-md transition-colors focus-within:border-aw-muted"
          >
            {/* Primary URL bar + Add URL action */}
            <div className="flex flex-wrap items-center gap-3 border-b px-4 py-3 sm:px-5">
              <Link2 size={20} className="shrink-0 text-aw-accent" />
              <input
                ref={urlRef}
                value={url}
                onChange={(e) => {
                  setUrl(e.target.value);
                  if (error) setError("");
                }}
                onKeyDown={handleUrlInputKeyDown}
                aria-label="Website URL"
                aria-invalid={submitted && !!error}
                placeholder="https://example.com"
                spellCheck={false}
                className="h-11 min-w-[200px] flex-1 bg-transparent font-aw-mono text-[17px] text-aw-fg outline-none placeholder:text-aw-muted/55"
              />
              {hasDraft && (
                <button
                  type="button"
                  onClick={resetDraft}
                  title="Clear saved research draft"
                  className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-md border border-aw-border/75 bg-aw-bg/60 px-3 text-[13px] font-medium text-aw-muted transition-colors hover:border-aw-muted hover:bg-aw-elevated hover:text-aw-fg"
                >
                  <RotateCcw size={15} />
                  <span>Clear Draft</span>
                </button>
              )}
              {extraUrls.length < 4 && (
                <button
                  type="button"
                  onClick={addExtraUrl}
                  className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-md border bg-aw-bg/80 px-3.5 text-[14px] font-medium text-aw-muted transition-colors hover:border-aw-muted hover:bg-aw-elevated hover:text-aw-fg"
                >
                  <Plus size={17} />
                  <span>Add URL</span>
                </button>
              )}
            </div>

            {/* Compact editable rows for additional URLs */}
            {extraUrls.map((u, idx) => (
              <div key={idx} className="flex items-center gap-3 border-b bg-aw-bg/35 px-4 py-2.5 sm:px-5">
                <span className="w-14 shrink-0 font-aw-mono text-[12px] uppercase tracking-wider text-aw-muted">
                  URL {idx + 2}
                </span>
                <input
                  value={u}
                  onChange={(e) => updateExtraUrl(idx, e.target.value)}
                  onKeyDown={handleUrlInputKeyDown}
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

            {/* Multi-URL Relationship Selector (shown only when 2+ URLs are added) */}
            {extraUrls.length >= 1 && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-aw-bg/45 px-4 py-2.5 sm:px-5">
                <span className="inline-flex items-center gap-2 text-[13px] font-medium text-aw-muted">
                  <GitCompareArrows size={15} className="text-aw-accent" />
                  <span>Multi-URL mode:</span>
                </span>
                <div role="radiogroup" aria-label="Multi-URL relationship mode" className="flex flex-wrap gap-1.5">
                  {URL_RELATIONSHIP_OPTIONS.map((opt) => {
                    const active = urlRelationship === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        title={opt.description}
                        onClick={() => setUrlRelationship(opt.id)}
                        className={`h-8 rounded-md border px-2.5 text-[13px] font-medium transition-colors ${
                          active
                            ? "border-aw-accent/65 bg-aw-accent/15 text-aw-fg"
                            : "border-aw-border/75 bg-aw-bg/70 text-aw-muted hover:border-aw-muted hover:text-aw-fg"
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Contextual Personal / Professional Profile suggestion when profile URLs are detected */}
            {profileSuggestion && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-aw-accent/35 bg-aw-accent/8 px-4 py-2.5 text-[13px] sm:px-5">
                <p className="flex items-center gap-2 text-aw-fg">
                  <Sparkles size={15} className="shrink-0 text-aw-accent" />
                  <span>{profileSuggestion.reason}</span>
                </p>
                <button
                  type="button"
                  onClick={() => setMode(profileSuggestion.label)}
                  className="h-8 shrink-0 rounded-md border border-aw-accent/60 bg-aw-bg px-3 text-[13px] font-medium text-aw-fg transition-colors hover:bg-aw-elevated"
                >
                  Use {profileSuggestion.label}
                </button>
              </div>
            )}

            {/* Large optional research instruction textarea */}
            <div className="px-4 pt-4 pb-3 sm:px-5">
              <textarea
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                rows={4}
                aria-label="Research instructions"
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    start();
                  }
                }}
                placeholder="What do you want to know?"
                className="block min-h-[124px] w-full resize-y bg-transparent text-[17px] leading-relaxed text-aw-fg outline-none placeholder:text-aw-muted/65"
              />
              <p className="mt-1.5 text-[13px] text-aw-muted">
                Optional — tell AWRA what you want to investigate or focus on. Press ⌘↵ / Ctrl+↵ to continue.
              </p>
            </div>

            {/* Aligned research controls toolbar & prominent Start Research CTA */}
            <div className="flex flex-col gap-3 border-t bg-aw-bg/30 px-4 py-3.5 sm:px-5 lg:flex-row lg:items-center lg:justify-between">
              <div className="flex flex-wrap items-center gap-2">
                <Menu
                  icon={<Telescope size={18} />}
                  label="Research mode"
                  shortLabel="Mode"
                  value={mode}
                  options={MODES}
                  onChange={(next) => {
                    setMode(next);
                    const m = modeByLabel(next);
                    if (m) saveSettings({ defaultMode: m.id });
                    if (next === "Website Comparison") {
                      setUrlRelationship("compare");
                      if (extraUrls.length === 0) setExtraUrls([""]);
                    } else if (next === "Competitor Research" && extraUrls.length === 0) {
                      setExtraUrls([""]);
                    }
                  }}
                />
                <Menu
                  icon={<Gauge size={18} />}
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
                  icon={<AlignLeft size={18} />}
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
                    placeholder="e.g. 1500 words"
                    maxLength={50}
                    className="h-10 w-40 rounded-md border bg-aw-bg px-3 font-aw-mono text-[14px] text-aw-fg outline-none focus:border-aw-muted"
                  />
                )}
                <Menu
                  icon={<BookMarked size={18} />}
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
                  className={`flex h-10 shrink-0 items-center gap-2 rounded-md border px-3 text-[15px] transition-colors ${
                    adv
                      ? "border-aw-muted bg-aw-elevated text-aw-fg"
                      : "border-aw-border/80 bg-aw-bg/70 text-aw-muted hover:border-aw-muted hover:bg-aw-elevated hover:text-aw-fg"
                  }`}
                >
                  <Settings2 size={18} />
                  <span>Advanced</span>
                </button>
              </div>

              <button
                type="submit"
                aria-label="Start Research"
                title="Start Research (⌘↵)"
                className="inline-flex h-11 w-full shrink-0 items-center justify-center gap-2 rounded-md bg-aw-accent px-5 text-[16px] font-semibold text-white shadow-sm transition-colors hover:bg-aw-accent-hover lg:w-auto"
              >
                <span>Start Research</span>
                <ArrowUp size={19} />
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
                    className="h-4 w-4 accent-aw-accent"
                  />
                </label>
                <label className="flex items-center justify-between gap-3">
                  <span>Discover public PDFs</span>
                  <input
                    type="checkbox"
                    checked={pdf}
                    onChange={(e) => setPdf(e.target.checked)}
                    className="h-4 w-4 accent-aw-accent"
                  />
                </label>
                <label className="flex items-center justify-between gap-3 sm:col-span-2">
                  <span>Development mock mode (sample data, zero external API calls)</span>
                  <input
                    type="checkbox"
                    checked={mock}
                    onChange={(e) => setMock(e.target.checked)}
                    className="h-4 w-4 accent-aw-accent"
                  />
                </label>
                <ProviderStatus />
              </div>
            )}
          </form>

          {submitted && error && (
            <p role="alert" className="mt-3 rounded-md border border-aw-accent/60 bg-aw-surface/92 px-4 py-2.5 text-[15px] text-aw-accent">
              {error}
            </p>
          )}
        </Reveal>
      </main>
    </div>
  );
}
