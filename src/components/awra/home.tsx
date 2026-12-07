"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { X } from "lucide-react";
import {
  buildResearchContextKey,
  buildTargetKey,
  clearResearchDraft,
  createResearchSessionId,
  loadResearchDraft,
  saveResearchDraft,
} from "@/lib/awra/draft";
import { CITATION_STYLES, DEPTHS, MODES } from "@/lib/awra/mock";
import { detectProfileSuggestion, modeByLabel, modeDef, URL_RELATIONSHIP_OPTIONS } from "@/lib/awra/modes";
import type { DepthId, ModeId, ReportLengthId, UrlRelationshipId } from "@/lib/awra/schema";
import {
  DEFAULT_REPORT_APPEARANCE,
  LANGUAGES,
  loadSettings,
  REPORT_APPEARANCE_CONTROLS,
  REPORT_LENGTH_LABELS,
  saveSettings,
  TONES,
  type ReportAppearance,
} from "@/lib/awra/settings";
import { AppHeader } from "./app-shell";
import { EditorialFooter } from "./editorial-footer";
import { Menu } from "./menu";
import { ProviderStatus } from "./provider-status";
import { MaskedHeading, ScrollDivider, ScrollGlide, ScrollHeroLift } from "./scroll-motion";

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
  const searchParams = useSearchParams();
  const forceNewSession = searchParams.get("new") === "1";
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
  const [reportAppearance, setReportAppearance] = useState<ReportAppearance>(DEFAULT_REPORT_APPEARANCE);
  const [error, setError] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [hydrated, setHydrated] = useState(false);
  const [hasDraft, setHasDraft] = useState(false);
  const urlRef = useRef<HTMLInputElement>(null);
  const navigatingRef = useRef(false);
  const clearedRef = useRef(false);
  const sessionIdRef = useRef<string>(createResearchSessionId());
  const loadedTargetKeyRef = useRef<string>("");
  const questionEditedRef = useRef<boolean>(false);

  useEffect(() => {
    const s = loadSettings();
    if (forceNewSession) {
      // Explicitly starting a new research job: create a clean session while preserving user preferences & saved reports
      clearedRef.current = true;
      clearResearchDraft();
      sessionIdRef.current = createResearchSessionId();
      loadedTargetKeyRef.current = "";
      questionEditedRef.current = false;
      // eslint-disable-next-line react-hooks/set-state-in-effect -- initialize fresh research session on ?new=1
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
      setReportAppearance(s.reportAppearance);
      setExt(true);
      setPdf(true);
      setHasDraft(false);
      setHydrated(true);
      return;
    }

    const draft = loadResearchDraft();
    if (draft) {
      sessionIdRef.current = draft.sessionId;
      loadedTargetKeyRef.current = draft.targetKey;
      questionEditedRef.current = false;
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
      setReportAppearance(s.reportAppearance);
      setExt(draft.external);
      setPdf(draft.pdf);
      setHasDraft(Boolean(draft.url.trim() || draft.extraUrls.some((u) => u.trim()) || draft.question.trim()));
    } else {
      sessionIdRef.current = createResearchSessionId();
      loadedTargetKeyRef.current = "";
      questionEditedRef.current = false;
      setMode(modeDef(s.defaultMode).label);
      setDepth((s.defaultDepth[0].toUpperCase() + s.defaultDepth.slice(1)) as (typeof DEPTHS)[number]);
      setCite(s.defaultCitation === "full" ? "Fully cited" : s.defaultCitation === "list" ? "Source list only" : "Key claims cited");
      setLengthLabel(lengthIdToLabel(s.defaultLength));
      setCustomLength(s.defaultCustomLength || "1200 words");
      setLanguage(s.defaultLanguage);
      setTone(s.defaultTone);
      setReportAppearance(s.reportAppearance);
    }
    setHydrated(true);
  }, [forceNewSession]);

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
    // eslint-disable-next-line react-hooks/set-state-in-effect -- sync draft clear visibility
    setHasDraft(anyInput);
    const timer = setTimeout(() => {
      if (!anyInput) return;
      const nextTargetKey = buildTargetKey(url, extraUrls);
      const targetChanged = Boolean(loadedTargetKeyRef.current && nextTargetKey && nextTargetKey !== loadedTargetKeyRef.current);
      if (targetChanged) {
        sessionIdRef.current = createResearchSessionId();
        loadedTargetKeyRef.current = nextTargetKey;
      }
      saveResearchDraft({
        sessionId: sessionIdRef.current,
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

  function handlePrimaryUrlChange(nextVal: string) {
    setUrl(nextVal);
    if (error) setError("");
    const trimmed = nextVal.trim();
    if (URL_RE.test(trimmed)) {
      const nextKey = buildTargetKey(trimmed, extraUrls);
      if (loadedTargetKeyRef.current && nextKey !== loadedTargetKeyRef.current) {
        // Switching to a new target website invalidates the previous session's stale plan & unedited instruction
        sessionIdRef.current = createResearchSessionId();
        loadedTargetKeyRef.current = nextKey;
        if (!questionEditedRef.current && question.trim()) {
          setQuestion("");
        }
      }
    }
  }

  function resetDraft() {
    clearedRef.current = true;
    clearResearchDraft();
    sessionIdRef.current = createResearchSessionId();
    loadedTargetKeyRef.current = "";
    questionEditedRef.current = false;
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
      setError("Enter a website URL to begin.");
      urlRef.current?.focus();
      return;
    }
    if (!URL_RE.test(url.trim())) {
      setError("Enter a valid public website URL (for example, https://example.com).");
      urlRef.current?.focus();
      return;
    }
    const extras = extraUrls.map((u) => u.trim()).filter(Boolean);
    if (extras.some((u) => !URL_RE.test(u))) {
      setError("One of the additional URLs is not a valid address.");
      return;
    }
    setError("");
    navigatingRef.current = true;

    const cid = currentCitationId;
    const lenId = lengthLabelToId(lengthLabel);
    const activeRel: UrlRelationshipId = extras.length > 0 ? urlRelationship : "combined";
    const nextTargetKey = buildTargetKey(url.trim(), extras);
    const existing = loadResearchDraft();
    const sameTarget = Boolean(existing && existing.targetKey === nextTargetKey);
    const activeSessionId = sameTarget ? existing!.sessionId : createResearchSessionId();
    // Never silently carry an unedited previous-session instruction across a target change
    const effectiveQuestion = !sameTarget && !questionEditedRef.current && existing?.question && question === existing.question ? "" : question;
    sessionIdRef.current = activeSessionId;
    loadedTargetKeyRef.current = nextTargetKey;

    const contextKey = buildResearchContextKey({
      url: url.trim(),
      extraUrls: extras,
      mode: currentModeId,
      urlRelationship: activeRel,
      depth: depth.toLowerCase() as DepthId,
      reportLength: lenId,
      customLength,
      question: effectiveQuestion,
    });

    saveResearchDraft({
      sessionId: activeSessionId,
      targetKey: nextTargetKey,
      contextKey,
      url: url.trim(),
      extraUrls: extras,
      urlRelationship: activeRel,
      question: effectiveQuestion,
      mode: currentModeId,
      depth: depth.toLowerCase() as DepthId,
      reportLength: lenId,
      customLength,
      citation: cid,
      language,
      tone,
      external: ext,
      pdf,
      ...(sameTarget
        ? {}
        : {
            answers: {},
            targetSubject: undefined,
            editedObjective: undefined,
            editedTopics: undefined,
            editedObjectives: undefined,
            editedSections: undefined,
            editedSearchQueries: undefined,
          }),
    });

    const p = new URLSearchParams({
      url: url.trim(),
      q: effectiveQuestion,
      mode: currentModeId,
      depth: depth.toLowerCase(),
      cite: cid,
      len: lenId,
      ext: ext ? "1" : "0",
      pdf: pdf ? "1" : "0",
      lang: language,
      tone,
      sid: activeSessionId,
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

const PRIMARY_RESEARCH_CATEGORY = {
  num: "01",
  title: "Websites",
  description:
    "Structure, offerings, pricing, documentation and verified claims extracted directly from any public website.",
} as const;

const SECONDARY_RESEARCH_CATEGORIES = [
  {
    num: "02",
    title: "Companies",
    description: "Business models, history, offerings and market positioning.",
  },
  {
    num: "03",
    title: "Competitors",
    description: "Compare businesses and understand their differences.",
  },
  {
    num: "04",
    title: "Custom research",
    description: "Investigate specific questions using public web sources.",
  },
] as const;

const CAPABILITIES = [
  {
    title: "Research multiple websites",
    detail: "Combine findings across related URLs, run side-by-side comparisons, or attach supporting references with per-site coverage.",
  },
  {
    title: "Choose the level of research detail",
    detail: "Set Quick, Standard, or Deep research budgets independently from concise or comprehensive report lengths.",
  },
  {
    title: "Inspect sources and citations",
    detail: "Check every retrieved page, verbatim excerpt, publication date, and source disagreement alongside inline citations.",
  },
  {
    title: "Edit reports before exporting",
    detail: "Modify paragraphs, add or reorder sections, exclude individual sources, and undo changes directly in the workspace.",
  },
  {
    title: "Save reports locally in the browser",
    detail: "Completed and partial reports persist automatically in local browser storage so you can reopen, search, or back them up as JSON.",
  },
  {
    title: "Download professional PDF reports",
    detail: "Export clean PDF documents with clickable citations and layout templates, or download Markdown and standalone HTML.",
  },
] as const;

  return (
    <div className="flex min-h-screen flex-col">
      <AppHeader />

      {/* Above-the-fold Hero + Research Composer */}
      <main className="mx-auto w-full max-w-[1060px] flex-1 px-6 sm:px-10">
        <section className="pt-5 pb-14 sm:pt-7 sm:pb-20">
          <ScrollHeroLift>
            <div className="max-w-4xl">
              <h1
                className="font-aw-serif text-[clamp(50px,6.5vw,92px)] font-normal leading-[0.98] tracking-[-0.024em] text-aw-fg"
                style={{ textShadow: "0 2px 28px color-mix(in srgb, var(--aw-bg) 88%, transparent)" }}
              >
                <span className="aw-mask-wrap">
                  <span className="aw-enter-mask block" style={{ animationDelay: "40ms" }}>
                    A better way
                  </span>
                </span>
                <span className="aw-mask-wrap">
                  <span className="aw-enter-mask block" style={{ animationDelay: "150ms" }}>
                    to <em className="italic font-normal">research</em> the web.
                  </span>
                </span>
              </h1>
              <p
                className="aw-enter-up mt-4 max-w-2xl text-[clamp(19px,1.75vw,23px)] font-normal leading-[1.45] text-aw-fg/82"
                style={{
                  animationDelay: "180ms",
                  textShadow: "0 1px 20px color-mix(in srgb, var(--aw-bg) 90%, transparent)",
                }}
              >
                Turn any website into an editable research report with sources you can verify.
              </p>
            </div>
          </ScrollHeroLift>

          <div className="aw-enter-up relative z-20 mt-6 sm:mt-7" style={{ animationDelay: "210ms" }}>
            <form
              noValidate
              onSubmit={(e) => {
                e.preventDefault();
                start();
              }}
              className="rounded-lg border border-aw-border/90 bg-aw-surface/92 shadow-lg shadow-black/12 backdrop-blur-md transition-colors focus-within:border-[var(--aw-input-focus)]"
            >
              {/* Primary URL bar */}
              <div className="flex flex-wrap items-center gap-3 border-b border-aw-border/75 px-5 py-2.5 sm:px-6">
                <input
                  ref={urlRef}
                  value={url}
                  onChange={(e) => handlePrimaryUrlChange(e.target.value)}
                  onKeyDown={handleUrlInputKeyDown}
                  aria-label="Website URL"
                  aria-invalid={submitted && !!error}
                  placeholder="Enter a website URL"
                  spellCheck={false}
                  className="h-12 min-w-[200px] flex-1 bg-transparent font-aw-mono text-[clamp(17px,1.45vw,20px)] text-aw-fg outline-none placeholder:font-aw placeholder:text-aw-muted/70"
                />
                <div className="flex items-center gap-3">
                  {hasDraft && (
                    <button
                      type="button"
                      onClick={resetDraft}
                      title="Clear saved draft"
                      className="h-9 px-2 text-[15px] text-aw-muted transition-colors hover:text-aw-fg"
                    >
                      Clear Draft
                    </button>
                  )}
                  {extraUrls.length < 4 && (
                    <button
                      type="button"
                      onClick={addExtraUrl}
                      className="h-9 rounded-md px-2.5 text-[16px] font-medium text-aw-muted transition-colors hover:bg-aw-elevated/70 hover:text-aw-fg"
                    >
                      + Add URL
                    </button>
                  )}
                </div>
              </div>

              {/* Additional URL rows */}
              {extraUrls.map((u, idx) => (
                <div key={idx} className="flex items-center gap-3 border-b border-aw-border/70 bg-aw-bg/25 px-5 py-2.5 sm:px-6">
                  <span className="w-14 shrink-0 text-[13px] font-medium text-aw-muted">URL {idx + 2}</span>
                  <input
                    value={u}
                    onChange={(e) => updateExtraUrl(idx, e.target.value)}
                    onKeyDown={handleUrlInputKeyDown}
                    aria-label={`Additional website URL ${idx + 2}`}
                    placeholder="Enter another website URL"
                    spellCheck={false}
                    className="h-10 min-w-0 flex-1 bg-transparent font-aw-mono text-[clamp(16px,1.35vw,18.5px)] text-aw-fg outline-none placeholder:font-aw placeholder:text-aw-muted/65"
                  />
                  <button
                    type="button"
                    onClick={() => removeExtraUrl(idx)}
                    aria-label={`Remove URL ${idx + 2}`}
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-aw-muted transition-colors hover:bg-aw-elevated hover:text-aw-fg"
                  >
                    <X size={16} />
                  </button>
                </div>
              ))}

              {/* Multi-URL Relationship Selector (shown only when 2+ URLs are added) */}
              {extraUrls.length >= 1 && (
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-aw-border/70 px-5 py-2.5 sm:px-6">
                  <span className="text-[14.5px] text-aw-muted">Multi-URL mode</span>
                  <div role="radiogroup" aria-label="Multi-URL relationship mode" className="flex flex-wrap gap-1">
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
                          className={`h-8 rounded-md px-3 text-[15px] transition-colors ${
                            active
                              ? "bg-aw-elevated font-medium text-aw-fg"
                              : "text-aw-muted hover:text-aw-fg"
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Contextual Personal / Professional Profile suggestion */}
              {profileSuggestion && (
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-aw-border/70 bg-aw-bg/35 px-5 py-2.5 text-[15px] sm:px-6">
                  <p className="text-aw-muted">{profileSuggestion.reason}</p>
                  <button
                    type="button"
                    onClick={() => setMode(profileSuggestion.label)}
                    className="shrink-0 font-medium text-aw-accent transition-opacity hover:opacity-80"
                  >
                    Use {profileSuggestion.label}
                  </button>
                </div>
              )}

              {/* Optional instructions textarea */}
              <div className="px-5 py-3 sm:px-6">
                <textarea
                  value={question}
                  onChange={(e) => {
                    questionEditedRef.current = true;
                    setQuestion(e.target.value);
                  }}
                  rows={3}
                  aria-label="Research instructions"
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      start();
                    }
                  }}
                  placeholder="What would you like to research? (Optional)"
                  className="block min-h-[82px] w-full resize-y bg-transparent text-[clamp(17px,1.45vw,19.5px)] leading-relaxed text-aw-fg outline-none placeholder:text-aw-muted/70"
                />
              </div>

              {/* Research options & primary submit action */}
              <div className="flex flex-col gap-3 border-t border-aw-border/75 px-4 py-3 sm:px-5 lg:flex-row lg:items-center lg:justify-between">
                <div className="flex flex-wrap items-center gap-1">
                  <Menu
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
                    label="Research depth"
                    shortLabel="Depth"
                    value={depth}
                    options={DEPTHS}
                    onChange={(next) => {
                      setDepth(next);
                      saveSettings({ defaultDepth: next.toLowerCase() as "quick" | "standard" | "deep" });
                    }}
                  />
                  <Menu
                    label="Report length"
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
                      className="h-9 w-36 rounded-md border bg-aw-bg px-2.5 font-aw-mono text-[14px] text-aw-fg outline-none"
                    />
                  )}
                  <Menu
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
                    className={`h-10 rounded-md px-2.5 text-[clamp(16px,1.25vw,17.5px)] transition-colors ${
                      adv ? "bg-aw-elevated font-medium text-aw-fg" : "text-aw-muted hover:bg-aw-elevated/70 hover:text-aw-fg"
                    }`}
                  >
                    Advanced
                  </button>
                </div>

                <button
                  type="submit"
                  aria-label="Start research"
                  title="Start research (⌘↵)"
                  className="inline-flex h-11 w-full shrink-0 items-center justify-center rounded-md bg-aw-accent px-6 text-[17px] font-medium text-white transition-colors hover:bg-aw-accent-hover sm:text-[18px] lg:w-auto"
                >
                  Start research
                </button>
              </div>

              {adv && (
                <div className="grid gap-4 border-t border-aw-border/75 bg-aw-bg/40 px-5 py-4 text-[15px] text-aw-muted sm:grid-cols-2 sm:px-6">
                  <label className="flex items-center justify-between gap-3">
                    <span>Output language</span>
                    <select
                      value={language}
                      onChange={(e) => {
                        setLanguage(e.target.value);
                        saveSettings({ defaultLanguage: e.target.value as (typeof LANGUAGES)[number] });
                      }}
                      className="h-10 rounded-md border bg-aw-surface px-3 text-[15px] text-aw-fg"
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
                      className="h-10 rounded-md border bg-aw-surface px-3 text-[15px] text-aw-fg"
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
                    <span>Development mock mode (sample data, no external requests)</span>
                    <input
                      type="checkbox"
                      checked={mock}
                      onChange={(e) => setMock(e.target.checked)}
                      className="h-4 w-4 accent-aw-accent"
                    />
                  </label>
                  <div className="space-y-2.5 border-t border-aw-border/60 pt-3.5 sm:col-span-2">
                    <p className="text-[13px] font-medium text-aw-fg">Report appearance</p>
                    <div className="grid gap-2.5 sm:grid-cols-2">
                      {REPORT_APPEARANCE_CONTROLS.map((ctrl) => (
                        <label key={ctrl.key} className="flex items-center justify-between gap-3 text-[14.5px]">
                          <span>{ctrl.label}</span>
                          <input
                            type="checkbox"
                            checked={reportAppearance[ctrl.key]}
                            onChange={(e) => {
                              const next = { ...reportAppearance, [ctrl.key]: e.target.checked };
                              setReportAppearance(next);
                              saveSettings({ reportAppearance: next });
                            }}
                            className="h-4 w-4 shrink-0 accent-aw-accent"
                          />
                        </label>
                      ))}
                    </div>
                  </div>
                  <ProviderStatus />
                </div>
              )}
            </form>

            {submitted && error && (
              <p role="alert" className="mt-3 text-[16px] text-aw-accent">
                {error}
              </p>
            )}
          </div>
        </section>

        {/* Scroll-Driven Editorial Sections (smooth inertial foreground motion; ASCII forest stays stationary) */}
        <div
          className="mb-12 space-y-16 rounded-2xl px-6 py-12 sm:mb-16 sm:space-y-22 sm:px-10 sm:py-16 md:px-12"
          style={{
            background: "linear-gradient(to bottom, color-mix(in srgb, var(--aw-bg) 56%, transparent), color-mix(in srgb, var(--aw-bg) 78%, transparent))",
            boxShadow: "0 0 60px 36px color-mix(in srgb, var(--aw-bg) 50%, transparent)",
          }}
        >
          <ScrollDivider />

          {/* Section 1: What you can research (Websites primary) */}
          <section aria-labelledby="what-you-can-research">
            <MaskedHeading
              id="what-you-can-research"
              className="font-aw-serif text-[clamp(38px,4vw,52px)] font-normal leading-[1.04] tracking-[-0.02em] text-aw-fg"
            >
              What you can <em className="italic">research</em>
            </MaskedHeading>

            {/* Primary focus: Websites */}
            <ScrollGlide staggerIndex={0} distance={24} className="mt-9">
              <div className="rounded-xl border border-aw-border/85 bg-aw-surface/85 px-6 py-7 backdrop-blur-sm sm:px-8 sm:py-8">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-baseline sm:justify-between">
                  <div className="flex items-baseline gap-3.5">
                    <span className="font-aw-mono text-[13px] text-aw-accent">
                      {PRIMARY_RESEARCH_CATEGORY.num}
                    </span>
                    <h3 className="font-aw-serif text-[clamp(30px,3vw,40px)] font-normal leading-[1.06] tracking-[-0.02em] text-aw-fg">
                      {PRIMARY_RESEARCH_CATEGORY.title}
                    </h3>
                  </div>
                  <span className="font-aw-mono text-[12px] tracking-[0.04em] text-aw-muted">
                    Primary focus
                  </span>
                </div>
                <p className="mt-3 max-w-3xl text-[clamp(18px,1.5vw,21px)] leading-[1.54] text-aw-fg/82">
                  {PRIMARY_RESEARCH_CATEGORY.description}
                </p>
              </div>
            </ScrollGlide>

            {/* Supporting research categories */}
            <div className="mt-10 grid gap-x-10 gap-y-9 sm:grid-cols-3">
              {SECONDARY_RESEARCH_CATEGORIES.map((item, idx) => (
                <ScrollGlide key={item.title} staggerIndex={idx + 1} distance={26}>
                  <ScrollDivider delayMs={idx * 70} className="mb-5" />
                  <span className="font-aw-mono text-[12px] text-aw-muted">{item.num}</span>
                  <h3 className="mt-1.5 text-[clamp(20px,1.65vw,23px)] font-medium leading-snug tracking-[-0.015em] text-aw-fg">
                    {item.title}
                  </h3>
                  <p className="mt-2 text-[clamp(17px,1.3vw,18.5px)] leading-[1.58] text-aw-fg/78">
                    {item.description}
                  </p>
                </ScrollGlide>
              ))}
            </div>
          </section>

          <ScrollDivider />

          {/* Section 2: Built for verifiable research */}
          <section aria-labelledby="awra-capabilities" className="px-1 py-2 sm:px-2 sm:py-4">
            <MaskedHeading
              id="awra-capabilities"
              className="font-aw-serif text-[clamp(38px,4vw,52px)] font-normal leading-[1.04] tracking-[-0.02em] text-aw-fg"
            >
              Built for <em className="italic">verifiable</em> research
            </MaskedHeading>
            <ul className="mt-10 grid gap-x-12 gap-y-10 sm:grid-cols-2">
              {CAPABILITIES.map((cap, idx) => (
                <li key={cap.title} className="px-1">
                  <ScrollGlide staggerIndex={idx % 2} distance={24}>
                    <ScrollDivider delayMs={(idx % 2) * 80} className="mb-5" />
                    <h3 className="text-[clamp(19px,1.55vw,22px)] font-medium leading-snug tracking-[-0.015em] text-aw-fg">
                      {cap.title}
                    </h3>
                    <p className="mt-2.5 text-[clamp(17px,1.28vw,18.5px)] leading-[1.6] text-aw-fg/76">
                      {cap.detail}
                    </p>
                  </ScrollGlide>
                </li>
              ))}
            </ul>
          </section>
        </div>
      </main>

      {/* Oversized Architectural AWRA Footer + 5x7 ASCII-Art Subtitle */}
      <EditorialFooter />
    </div>
  );
}
