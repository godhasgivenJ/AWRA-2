"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Check, ChevronDown, Loader2 } from "lucide-react";
import {
  buildResearchContextKey,
  buildTargetKey,
  createResearchSessionId,
  invalidatePlanForContext,
  loadPlanForContext,
  loadResearchDraft,
  saveResearchDraft,
} from "@/lib/awra/draft";
import { buildPlan, hostOf, validatePlanEntityConsistency } from "@/lib/awra/modes";
import { buildMockReport, MOCK_REPORT } from "@/lib/awra/mock-report";
import { TIMELINE } from "@/lib/awra/mock";
import type { Counters, ModeId, Plan, ProgressEvent, Report, RequestInput, Stage, UrlRelationshipId } from "@/lib/awra/schema";
import { accessTokenHeaders } from "@/lib/awra/settings";
import { getSavedReport, type SavedReport } from "@/lib/awra/storage";
import { AppHeader } from "./app-shell";
import { useAwraShell } from "./awra-root";
import { PlanEditor } from "./plan-editor";
import { ReportWorkspace } from "./report-workspace";
import { Reveal } from "./reveal";

const STAGE_ORDER: Stage[] = [
  "understanding",
  "planning",
  "discovering",
  "extracting",
  "searching",
  "processing",
  "analysing",
  "generating",
];

const PROGRESS_PHASES: { key: Stage[]; label: string }[] = [
  { key: ["understanding", "planning", "discovering"], label: "Discovering relevant information..." },
  { key: ["extracting"], label: "Reading website content..." },
  { key: ["searching"], label: "Cross-checking available sources..." },
  { key: ["processing", "analysing"], label: "Analysing research findings..." },
  { key: ["generating"], label: "Preparing your report..." },
];

function friendlyStageLabel(stage?: Stage, fallback?: string): string {
  switch (stage) {
    case "understanding":
    case "planning":
    case "discovering":
      return "Discovering relevant information...";
    case "extracting":
      return "Reading website content...";
    case "searching":
      return "Cross-checking available sources...";
    case "processing":
    case "analysing":
      return "Analysing research findings...";
    case "generating":
      return "Preparing your report...";
    default:
      return fallback || "Discovering relevant information...";
  }
}

function humanizeResearchError(code: string, rawMessage: string): { headline: string; detail?: string } {
  const low = `${code} ${rawMessage}`.toLowerCase();
  if (code === "TIMEOUT" || low.includes("timeout") || low.includes("timed out") || low.includes("time limit")) {
    return {
      headline: "We couldn't retrieve enough information within the research time limit.",
      detail: rawMessage && rawMessage !== "We couldn't retrieve enough information within the research time limit." ? rawMessage : undefined,
    };
  }
  if (code === "CANCELLED" || low.includes("cancelled")) {
    return { headline: "Research was cancelled before completion." };
  }
  if (code === "WEBSITE_INACCESSIBLE" || low.includes("no sources could be collected")) {
    return {
      headline: "We couldn't access enough public content from the submitted website(s).",
      detail: rawMessage,
    };
  }
  if (code === "UNAUTHORIZED") {
    return {
      headline: "A deployment access token is required to run live research.",
      detail: "Open Settings (or Advanced → Server Providers) and enter your session access token.",
    };
  }
  if (code === "LIVE_RESEARCH_DISABLED") {
    return {
      headline: "Live research is disabled on this public deployment to protect shared free-tier API keys.",
      detail: "Enable Development mock mode on the homepage to preview the full research workflow without external API calls.",
    };
  }
  if (code === "BUSY") {
    return { headline: "Another research job is currently running. Please wait a moment and try again." };
  }
  if (code === "MISSING_API_KEY") {
    return {
      headline: "No free-tier AI provider is currently configured on the server.",
      detail: rawMessage,
    };
  }
  return {
    headline: rawMessage || "Research could not be completed.",
    detail: code ? `Code: ${code}` : undefined,
  };
}

/** Setup -> live/mock progress -> structured report workspace, or local recovery via ?id=... */
export function Workspace() {
  const sp = useSearchParams();
  const { setActivity } = useAwraShell();
  const savedId = sp.get("id") || "";
  const urlSessionId = sp.get("sid") || "";
  const mock = sp.get("mock") === "1" || (!sp.get("url") && !savedId);
  const url = sp.get("url") || (mock ? "https://acme.example" : "");
  const question = sp.get("q") || "";
  const host = url ? hostOf(url) : "";
  const [overrideMode, setOverrideMode] = useState<ModeId | null>(null);

  const relParam = sp.get("rel");
  const urlRelationship: UrlRelationshipId =
    relParam === "compare" || relParam === "primary_references" ? relParam : "combined";

  const base = useMemo<RequestInput>(
    () => ({
      url: url || "https://example.com",
      question,
      mode: (overrideMode || sp.get("mode") || "website_summary") as RequestInput["mode"],
      depth: (sp.get("depth") || "standard") as RequestInput["depth"],
      citation: (sp.get("cite") || "key") as RequestInput["citation"],
      reportLength: (sp.get("len") || "standard") as RequestInput["reportLength"],
      customLength: sp.get("clen") || "",
      external: sp.get("ext") !== "0",
      pdf: sp.get("pdf") !== "0",
      language: sp.get("lang") || "English",
      tone: sp.get("tone") || "Neutral",
      urlRelationship,
      extraUrls: (sp.get("x") || "").split(/[\s,]+/).filter(Boolean).slice(0, 4),
    }),
    [sp, url, question, overrideMode, urlRelationship],
  );

  const targetKey = useMemo(() => buildTargetKey(base.url, base.extraUrls ?? []), [base.url, base.extraUrls]);
  const contextKey = useMemo(
    () =>
      buildResearchContextKey({
        url: base.url,
        extraUrls: base.extraUrls ?? [],
        mode: base.mode,
        urlRelationship: base.urlRelationship,
        depth: base.depth,
        reportLength: base.reportLength,
        customLength: base.customLength,
        question: base.question,
      }),
    [base],
  );

  const [sessionId, setSessionId] = useState<string>(() => urlSessionId || createResearchSessionId());
  const [plan, setPlan] = useState<Plan>(() => buildPlan({ ...base, sessionId: urlSessionId || undefined, contextKey }));
  const [phase, setPhase] = useState<"loading" | "plan" | "running" | "done" | "error">(savedId ? "loading" : "plan");
  const [lastAnswers, setLastAnswers] = useState<Record<string, string>>({});
  const requestSeqRef = useRef(0);

  // Strict session & target isolation: whenever target URL(s), contextKey, or savedId change,
  // abort any obsolete in-flight request, clear stale results/diagnostics, and validate entity consistency.
  useEffect(() => {
    if (savedId) return;
    // Cancel any obsolete in-flight research request when target/session changes
    if (ctl.current) {
      ctl.current.abort();
      ctl.current = null;
    }
    requestSeqRef.current += 1;
    submitting.current = false;

    const sites = [base.url, ...(base.extraUrls ?? [])].filter(Boolean);
    const matchingDraft = !mock ? loadResearchDraft(targetKey) : null;
    const nextSessionId =
      urlSessionId ||
      (matchingDraft && matchingDraft.targetKey === targetKey ? matchingDraft.sessionId : createResearchSessionId());
    // eslint-disable-next-line react-hooks/set-state-in-effect -- isolate research session when target/context changes
    setSessionId(nextSessionId);
    setReport(null);
    setSavedRecord(undefined);
    setEvents([]);
    setCounters(null);
    setLiveErr(null);
    setPhase("plan");

    const built = buildPlan({ ...base, sessionId: nextSessionId, contextKey });
    if (!mock) {
      const cached = loadPlanForContext(contextKey, targetKey);
      const sourceDraft =
        cached ??
        (matchingDraft && matchingDraft.targetKey === targetKey && matchingDraft.contextKey === contextKey ? matchingDraft : null);
      if (sourceDraft) {
        const candidate: Plan = {
          ...built,
          ...(sourceDraft.targetSubject ? { targetSubject: sourceDraft.targetSubject } : {}),
          ...(sourceDraft.editedObjective ? { objective: sourceDraft.editedObjective } : {}),
          ...(sourceDraft.editedObjectives?.length
            ? {
                objectives: sourceDraft.editedObjectives,
                topics: sourceDraft.editedObjectives.filter((o) => !o.removed).map((o) => o.text),
              }
            : sourceDraft.editedTopics?.length
              ? { topics: sourceDraft.editedTopics }
              : {}),
          ...(sourceDraft.editedSections?.length ? { sections: sourceDraft.editedSections } : {}),
          ...(sourceDraft.editedSearchQueries?.length
            ? { searchQueries: sourceDraft.editedSearchQueries.slice(0, built.budget.searches) }
            : {}),
        };
        // Entity consistency gate before displaying Stage 2: reject & invalidate any stale cross-entity plan!
        const check = validatePlanEntityConsistency(sites, candidate);
        if (check.valid) {
          setPlan(candidate);
          setLastAnswers(sourceDraft.answers ?? {});
          return;
        }
        invalidatePlanForContext(contextKey);
      }
      setLastAnswers({});
    }
    setPlan(built);
  }, [base, savedId, mock, targetKey, contextKey, urlSessionId]);

  const [step, setStep] = useState(0);
  const [events, setEvents] = useState<ProgressEvent[]>([]);
  const [counters, setCounters] = useState<Counters | null>(null);
  const [liveErr, setLiveErr] = useState<{
    code: string;
    message: string;
    preCollection?: boolean;
    retryAfterSeconds?: number;
    details?: string[];
  } | null>(null);
  const [cooldownLeft, setCooldownLeft] = useState<number>(0);
  const [report, setReport] = useState<Report | null>(null);
  const [savedRecord, setSavedRecord] = useState<SavedReport | undefined>(undefined);
  const ctl = useRef<AbortController | null>(null);
  const submitting = useRef(false);

  // Accurate 1-second countdown ONLY when a real server-reported retryAfterSeconds is present (never invented)
  useEffect(() => {
    if (!liveErr?.retryAfterSeconds || liveErr.retryAfterSeconds <= 0) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- sync countdown reset
      setCooldownLeft(0);
      return;
    }
    setCooldownLeft(liveErr.retryAfterSeconds);
    const iv = setInterval(() => {
      setCooldownLeft((prev) => (prev > 1 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(iv);
  }, [liveErr]);

  const lastStageEvent = [...events].reverse().find((e) => e.type === "stage");
  const currentStage = lastStageEvent?.type === "stage" ? lastStageEvent.stage : undefined;

  // Synchronize real research stages with the ASCII forest background animation (including pulse during AI analysis)
  useEffect(() => {
    if (phase !== "running") {
      setActivity({ active: false, stageIndex: 0, analysing: false });
      return;
    }
    if (mock) {
      const mockLabel = TIMELINE[Math.min(step, TIMELINE.length - 1)]?.label;
      setActivity({
        active: true,
        stageIndex: step + 1,
        stageLabel: mockLabel,
        analysing: step >= TIMELINE.length - 2,
      });
    } else if (lastStageEvent && lastStageEvent.type === "stage") {
      const idx = Math.max(0, STAGE_ORDER.indexOf(lastStageEvent.stage));
      setActivity({
        active: true,
        stageIndex: idx + 1,
        stageLabel: lastStageEvent.label,
        analysing: lastStageEvent.stage === "analysing" || lastStageEvent.stage === "processing",
      });
    } else {
      setActivity({ active: true, stageIndex: 1, stageLabel: "Discovering relevant information...", analysing: false });
    }
  }, [phase, mock, step, lastStageEvent, setActivity]);

  useEffect(() => () => setActivity({ active: false, stageIndex: 0, analysing: false }), [setActivity]);

  // Restore saved report from IndexedDB on mount/refresh when ?id=... is present (zero API calls).
  const loadedReportId = report?.id;
  useEffect(() => {
    if (!savedId || loadedReportId === savedId) return;
    let active = true;
    setPhase("loading");
    getSavedReport(savedId).then((rec) => {
      if (!active) return;
      if (rec) {
        setSavedRecord(rec);
        setReport(rec.doc.report);
        setPhase("done");
      } else {
        setLiveErr({ code: "NOT_FOUND", message: "Saved report was not found in this browser's local storage." });
        setPhase("error");
      }
    });
    return () => {
      active = false;
    };
  }, [savedId, loadedReportId]);

  useEffect(() => {
    if (!mock || phase !== "running") return;
    if (step >= TIMELINE.length) {
      setSavedRecord(undefined);
      setReport(buildMockReport(base, plan));
      setPhase("done");
      return;
    }
    const t = setTimeout(() => setStep((s) => s + 1), 450);
    return () => clearTimeout(t);
  }, [mock, phase, step, base, plan]);

  useEffect(() => () => ctl.current?.abort(), []);

  async function startLive(answers: Record<string, string>, opts: { forceExternal?: boolean } = {}) {
    if (submitting.current || phase === "running") return;

    // Entity consistency check BEFORE sending any network request: rebuild cleanly if stale plan detected
    const sites = [base.url, ...(base.extraUrls ?? [])].filter(Boolean);
    const consistency = validatePlanEntityConsistency(sites, plan);
    if (!consistency.valid) {
      invalidatePlanForContext(contextKey);
      const rebuilt = buildPlan({ ...base, sessionId, contextKey });
      setPlan(rebuilt);
      setLiveErr({
        code: "PLAN_ENTITY_MISMATCH",
        message: "Research plan did not match the current target website and has been rebuilt. Review and click Retry.",
        preCollection: true,
        details: consistency.reasons,
      });
      setPhase("plan");
      return;
    }

    submitting.current = true;
    const myReqSeq = ++requestSeqRef.current;
    setLastAnswers(answers);
    setPhase("running");
    setEvents([]);
    setCounters(null);
    setLiveErr(null);
    setSavedRecord(undefined);
    const c = new AbortController();
    ctl.current = c;
    let finalReport: Report | null = null;
    let streamErr: {
      code: string;
      message: string;
      preCollection?: boolean;
      retryAfterSeconds?: number;
      details?: string[];
    } | null = null;
    try {
      const res = await fetch("/api/awra/research", {
        method: "POST",
        signal: c.signal,
        headers: { "content-type": "application/json", ...accessTokenHeaders() },
        body: JSON.stringify({
          ...base,
          sessionId,
          contextKey,
          external: opts.forceExternal ? true : base.external,
          targetSubject: plan.targetSubject ?? "",
          answers,
          plan: {
            objective: plan.objective,
            targetSubject: plan.targetSubject,
            topics: plan.topics,
            objectives: plan.objectives,
            searchQueries: plan.searchQueries,
            sections: plan.sections,
            scopeAction: "merge",
          },
        }),
      });
      if (myReqSeq !== requestSeqRef.current) return; // Ignore delayed responses from obsolete sessions
      if (!res.ok || !res.body) {
        const j = await res.json().catch(() => null);
        if (myReqSeq !== requestSeqRef.current) return;
        setLiveErr({
          code: j?.error?.code ?? `HTTP_${res.status}`,
          message: j?.error?.message ?? `Request failed (${res.status})`,
        });
        setPhase("error");
        return;
      }
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (myReqSeq !== requestSeqRef.current) {
          void reader.cancel();
          return;
        }
        buf += dec.decode(value, { stream: true });
        const lines = buf.split("\n");
        buf = lines.pop() ?? "";
        for (const l of lines) {
          if (!l.trim()) continue;
          const ev = JSON.parse(l) as ProgressEvent;
          if (myReqSeq !== requestSeqRef.current) return;
          setEvents((e) => [...e, ev]);
          if (ev.type === "stage") setCounters(ev.counters);
          else if (ev.type === "report") finalReport = ev.report;
          else if (ev.type === "error") {
            streamErr = ev.error;
            setLiveErr(ev.error);
          }
        }
      }
      if (myReqSeq !== requestSeqRef.current) return;
      if (finalReport) {
        setReport(finalReport);
        setPhase("done");
      } else if (streamErr?.preCollection) {
        // Persist all settings & plan edits locally under this session and stay on the planning screen
        saveResearchDraft({
          sessionId,
          targetKey,
          contextKey,
          url: base.url,
          extraUrls: base.extraUrls,
          urlRelationship: base.urlRelationship,
          question: base.question,
          mode: base.mode,
          depth: base.depth,
          citation: base.citation,
          reportLength: base.reportLength,
          customLength: base.customLength,
          external: base.external,
          pdf: base.pdf,
          language: base.language,
          tone: base.tone,
          targetSubject: plan.targetSubject,
          editedObjective: plan.objective,
          editedObjectives: plan.objectives,
          editedTopics: plan.topics,
          editedSections: plan.sections,
          editedSearchQueries: plan.searchQueries,
          answers,
        });
        setPhase("plan");
      } else {
        setPhase("error");
      }
    } catch (e) {
      if (myReqSeq !== requestSeqRef.current) return;
      setLiveErr(
        c.signal.aborted
          ? { code: "CANCELLED", message: "Research cancelled." }
          : { code: "NETWORK_ERROR", message: e instanceof Error ? e.message : "Research failed" },
      );
      setPhase("error");
    } finally {
      if (myReqSeq === requestSeqRef.current) {
        submitting.current = false;
      }
    }
  }

  const start = (answers: Record<string, string>) => {
    if (mock) {
      setStep(0);
      setPhase("running");
    } else {
      void startLive(answers);
    }
  };

  const handleSwitchMode = (nextMode: ModeId) => {
    setOverrideMode(nextMode);
    saveResearchDraft({ mode: nextMode, editedObjective: undefined, editedTopics: undefined, editedSections: undefined, editedSearchQueries: undefined });
  };

  if (phase === "done" && report) {
    const isMockReport = sp.get("mock") === "1" || report.id === MOCK_REPORT.id || report.id.startsWith("rpt_mock");
    const reportPrimaryHost = report.websites[0] ? hostOf(report.websites[0]) : savedRecord?.primaryDomain || host || "";
    return (
      <ReportWorkspace
        key={report.id}
        report={report}
        saved={savedRecord}
        mock={isMockReport}
        host={reportPrimaryHost}
        autoRetryOnOpen={sp.get("retry") === "1"}
      />
    );
  }

  // Separate warnings cleanly: Category B friendly notices for primary UI; Category A non-critical technical details in collapsed drawer
  const warningEvents = events.filter((e): e is Extract<ProgressEvent, { type: "warning" }> => e.type === "warning");
  const recoverableNotices = [
    ...new Set(
      warningEvents
        .filter((w) => w.category === "provider_recoverable" || w.category === "blocking")
        .map((w) => w.userMessage || (w.category === "blocking" ? w.message : "Switching to an alternative AI provider...")),
    ),
  ];
  const technicalLogs = warningEvents.map((w) => w.message);

  const activePhaseIdx = mock
    ? Math.min(PROGRESS_PHASES.length - 1, Math.floor((step / Math.max(1, TIMELINE.length)) * PROGRESS_PHASES.length))
    : Math.max(0, PROGRESS_PHASES.findIndex((p) => currentStage && p.key.includes(currentStage)));

  return (
    <div className="flex min-h-screen flex-col">
      <AppHeader />

      <main className="mx-auto w-full max-w-[960px] flex-1 px-6 py-10 sm:px-10">
        {phase === "loading" ? (
          <div className="rounded-lg border border-aw-border/80 bg-aw-surface/90 p-7 backdrop-blur-md">
            <p className="flex items-center gap-3 text-[15px] text-aw-muted">
              <Loader2 size={18} className="animate-spin text-aw-accent" />
              <span>Restoring saved report…</span>
            </p>
          </div>
        ) : (
          <article>
            <Reveal>
              <p className="font-aw-mono text-[13px] text-aw-muted">
                {[url, ...(base.extraUrls ?? [])].filter(Boolean).join("  ·  ")}
              </p>
              <h1 className="mt-2 font-aw-serif text-[clamp(34px,3.6vw,46px)] font-normal leading-[1.06] tracking-[-0.02em]">
                {mock && question ? question : `Research Plan: ${plan.targetSubject || host || "New Research"}`}
              </h1>
            </Reveal>

            {phase === "plan" && (
              <Reveal delayMs={60}>
                {liveErr?.preCollection && (
                  <div
                    role="alert"
                    className="mt-6 space-y-3 rounded-lg border border-amber-500/50 bg-aw-surface/94 p-5 backdrop-blur-md"
                  >
                    <div>
                      <p className="text-[17px] font-medium text-aw-fg">Research temporarily unavailable</p>
                      <p className="mt-1 text-[14.5px] text-aw-muted">
                        AI providers are currently unavailable. Your research settings have been saved.
                      </p>
                      {cooldownLeft > 0 && (
                        <p className="mt-1.5 font-aw-mono text-[12.5px] text-aw-fg/90">
                          Remaining cooldown: {cooldownLeft}s
                        </p>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2.5 text-[14px]">
                      <button
                        type="button"
                        onClick={() => void startLive(lastAnswers)}
                        className="inline-flex h-9 items-center rounded-md bg-aw-accent px-4 font-medium text-white transition-colors hover:bg-aw-accent-hover"
                      >
                        Retry
                      </button>
                    </div>
                    <details className="rounded-md border border-aw-border/75 bg-aw-bg/45 px-4 py-2.5 text-[12px] text-aw-muted">
                      <summary className="cursor-pointer font-medium text-aw-fg">Technical details</summary>
                      <div className="mt-2 space-y-1 font-aw-mono">
                        <p>Error category: {liveErr.code}</p>
                        {liveErr.message && <p>{liveErr.message}</p>}
                        {(liveErr.details ?? []).map((d, i) => (
                          <p key={i}>• {d}</p>
                        ))}
                      </div>
                    </details>
                  </div>
                )}
                <PlanEditor
                  key={`${sessionId}:${contextKey}`}
                  base={base}
                  plan={plan}
                  setPlan={setPlan}
                  mock={mock}
                  sessionId={sessionId}
                  targetKey={targetKey}
                  contextKey={contextKey}
                  onStart={start}
                  onSwitchMode={handleSwitchMode}
                />
              </Reveal>
            )}

            {phase === "error" && (() => {
              const friendly = humanizeResearchError(liveErr?.code ?? "", liveErr?.message ?? "");
              return (
                <Reveal>
                  <div role="alert" className="mt-8 space-y-4 rounded-lg border border-aw-accent/45 bg-aw-surface/92 p-6 backdrop-blur-md">
                    <div>
                      <p className="text-[17px] font-medium text-aw-fg">{friendly.headline}</p>
                      <p className="mt-1 text-[14px] text-aw-muted">
                        Your research draft and edited plan have been preserved.
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2.5 text-[14px] text-aw-fg">
                      {!savedId && !mock && (
                        <>
                          <button
                            type="button"
                            onClick={() => void startLive(lastAnswers)}
                            className="inline-flex h-9 items-center rounded-md bg-aw-accent px-4 font-medium text-white transition-colors hover:bg-aw-accent-hover"
                          >
                            Retry collection
                          </button>
                          <button
                            type="button"
                            onClick={() => void startLive(lastAnswers, { forceExternal: true })}
                            className="inline-flex h-9 items-center rounded-md border bg-aw-bg/80 px-4 font-medium hover:bg-aw-elevated"
                          >
                            Search alternative sources
                          </button>
                        </>
                      )}
                      {!savedId && (
                        <button
                          type="button"
                          onClick={() => setPhase("plan")}
                          className="h-9 rounded-md border bg-aw-bg/80 px-4 hover:bg-aw-elevated"
                        >
                          Return to research plan
                        </button>
                      )}
                      <Link href="/awra/saved" className="px-2 text-aw-muted underline hover:text-aw-fg">
                        Saved Reports
                      </Link>
                      <Link href="/awra" className="px-2 text-aw-muted underline hover:text-aw-fg">
                        Edit URLs
                      </Link>
                    </div>
                    {(friendly.detail || technicalLogs.length > 0) && (
                      <details className="rounded-md border border-aw-border/75 bg-aw-bg/45 px-4 py-2.5 text-[12px] text-aw-muted">
                        <summary className="cursor-pointer font-medium text-aw-fg">Technical Details</summary>
                        <div className="mt-2 space-y-1 font-aw-mono">
                          {liveErr?.code && <p>Error category: {liveErr.code}</p>}
                          {friendly.detail && <p>{friendly.detail}</p>}
                          {technicalLogs.slice(-6).map((log, i) => (
                            <p key={i}>• {log}</p>
                          ))}
                        </div>
                      </details>
                    )}
                  </div>
                </Reveal>
              );
            })()}

            {phase === "running" && (
              <Reveal>
                <div
                  className="mt-8 space-y-6 rounded-lg border border-aw-border/80 bg-aw-surface/90 p-6 backdrop-blur-md sm:p-7"
                  aria-live="polite"
                >
                  {/* Primary Stage Indicator */}
                  <div className="flex flex-wrap items-center justify-between gap-4">
                    <div className="flex items-center gap-3">
                      <Loader2 size={18} className="animate-spin text-aw-accent" />
                      <h2 className="text-[19px] font-medium text-aw-fg">
                        {mock
                          ? PROGRESS_PHASES[activePhaseIdx].label
                          : friendlyStageLabel(currentStage, lastStageEvent?.type === "stage" ? lastStageEvent.label : undefined)}
                      </h2>
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        if (mock) {
                          setLiveErr({ code: "CANCELLED", message: "Mock research preview cancelled." });
                          setPhase("error");
                        } else {
                          ctl.current?.abort();
                        }
                      }}
                      className="h-9 rounded-md border bg-aw-bg/80 px-3.5 text-[13.5px] font-medium text-aw-fg transition-colors hover:bg-aw-elevated"
                    >
                      Cancel research
                    </button>
                  </div>

                  {/* Clean Headline Progress Metrics */}
                  <div className="grid gap-4 border-y border-aw-border/70 py-4 sm:grid-cols-2">
                    <div>
                      <p className="text-[12px] text-aw-muted">Website pages analysed</p>
                      <p className="mt-0.5 font-aw-mono text-[20px] font-medium text-aw-fg">
                        {mock ? Math.min(step, 3) : counters?.pagesRetrieved ?? 0}
                      </p>
                    </div>
                    <div>
                      <p className="text-[12px] text-aw-muted">Sources collected</p>
                      <p className="mt-0.5 font-aw-mono text-[20px] font-medium text-aw-fg">
                        {mock ? Math.min(step + 1, 4) : counters?.sources ?? 0}
                      </p>
                    </div>
                  </div>

                  {/* Clean Stage Progression Steps */}
                  <ol className="space-y-2">
                    {PROGRESS_PHASES.map((item, idx) => {
                      const done = idx < activePhaseIdx;
                      const active = idx === activePhaseIdx;
                      return (
                        <li
                          key={item.label}
                          className={`flex items-center gap-3 py-1.5 text-[14.5px] transition-colors ${
                            active ? "font-medium text-aw-fg" : done ? "text-aw-fg/80" : "text-aw-muted/70"
                          }`}
                        >
                          <span
                            className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] ${
                              done
                                ? "bg-aw-accent/15 text-aw-accent"
                                : active
                                  ? "border border-aw-accent text-aw-accent"
                                  : "border border-aw-border text-aw-muted"
                            }`}
                          >
                            {done ? <Check size={12} /> : idx + 1}
                          </span>
                          <span>{item.label}</span>
                        </li>
                      );
                    })}
                  </ol>

                  {/* Category B: Calm Recoverable Provider Status Notice */}
                  {!mock && recoverableNotices.length > 0 && (
                    <div className="border-t border-aw-border/70 pt-3 text-[13.5px] text-aw-muted">
                      {recoverableNotices.slice(-2).map((msg, i) => (
                        <p key={i}>{msg}</p>
                      ))}
                    </div>
                  )}

                  {/* Optional Collapsed Research Details */}
                  {!mock && (counters || technicalLogs.length > 0) && (
                    <details className="rounded-md border border-aw-border/75 bg-aw-bg/40 px-4 py-2.5 text-[13px] text-aw-muted">
                      <summary className="flex cursor-pointer list-none items-center justify-between font-medium text-aw-fg">
                        <span>Research Details</span>
                        <ChevronDown size={15} className="text-aw-muted" />
                      </summary>
                      <div className="mt-3 space-y-2 border-t border-aw-border/70 pt-3">
                        {counters && (
                          <p className="font-aw-mono text-[12px]">
                            Pages: {counters.pagesRetrieved} analysed / {counters.pagesAttempted} attempted ({counters.pagesDiscovered} discovered) · Searches: {counters.used.search}/{counters.limits.search} · AI attempts: {counters.used.ai}/{counters.limits.ai}
                          </p>
                        )}
                        {technicalLogs.length > 0 && (
                          <ul className="max-h-36 space-y-1 overflow-y-auto font-aw-mono text-[12px] opacity-85">
                            {technicalLogs.slice(-8).map((log, i) => (
                              <li key={i}>• {log}</li>
                            ))}
                          </ul>
                        )}
                      </div>
                    </details>
                  )}
                </div>
              </Reveal>
            )}
          </article>
        )}
      </main>
    </div>
  );
}
