"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Check, ChevronDown, FileText, Globe, Loader2, RefreshCw, Search } from "lucide-react";
import { loadResearchDraft, saveResearchDraft } from "@/lib/awra/draft";
import { buildPlan, hostOf } from "@/lib/awra/modes";
import { buildMockReport, MOCK_REPORT } from "@/lib/awra/mock-report";
import { TIMELINE } from "@/lib/awra/mock";
import type { Counters, ModeId, Plan, ProgressEvent, Report, RequestInput, Stage, UrlRelationshipId } from "@/lib/awra/schema";
import { accessTokenHeaders } from "@/lib/awra/settings";
import { getSavedReport, type SavedReport } from "@/lib/awra/storage";
import { AppHeader, AppLeftSidebar } from "./app-shell";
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

  const [plan, setPlan] = useState<Plan>(() => buildPlan(base));
  const [phase, setPhase] = useState<"loading" | "plan" | "running" | "done" | "error">(savedId ? "loading" : "plan");
  const [lastAnswers, setLastAnswers] = useState<Record<string, string>>({});

  useEffect(() => {
    if (savedId) return;
    const built = buildPlan(base);
    if (!mock) {
      const draft = loadResearchDraft();
      if (draft && draft.url.trim() === base.url.trim() && draft.mode === base.mode) {
        if (draft.targetSubject) built.targetSubject = draft.targetSubject;
        if (draft.editedObjective) built.objective = draft.editedObjective;
        if (draft.editedTopics?.length) built.topics = draft.editedTopics;
        if (draft.editedSections?.length) built.sections = draft.editedSections;
        if (draft.editedSearchQueries?.length) built.searchQueries = draft.editedSearchQueries.slice(0, built.budget.searches);
        if (draft.answers && Object.keys(draft.answers).length) {
          // eslint-disable-next-line react-hooks/set-state-in-effect -- hydrate saved questionnaire answers
          setLastAnswers(draft.answers);
        }
      }
    }
    setPlan(built);
  }, [base, savedId, mock]);

  const [step, setStep] = useState(0);
  const [events, setEvents] = useState<ProgressEvent[]>([]);
  const [counters, setCounters] = useState<Counters | null>(null);
  const [liveErr, setLiveErr] = useState<{ code: string; message: string } | null>(null);
  const [report, setReport] = useState<Report | null>(null);
  const [savedRecord, setSavedRecord] = useState<SavedReport | undefined>(undefined);
  const ctl = useRef<AbortController | null>(null);
  const submitting = useRef(false);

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
    submitting.current = true;
    setLastAnswers(answers);
    setPhase("running");
    setEvents([]);
    setCounters(null);
    setLiveErr(null);
    setSavedRecord(undefined);
    const c = new AbortController();
    ctl.current = c;
    let finalReport: Report | null = null;
    try {
      const res = await fetch("/api/awra/research", {
        method: "POST",
        signal: c.signal,
        headers: { "content-type": "application/json", ...accessTokenHeaders() },
        body: JSON.stringify({
          ...base,
          external: opts.forceExternal ? true : base.external,
          targetSubject: plan.targetSubject ?? "",
          answers,
          plan: {
            objective: plan.objective,
            targetSubject: plan.targetSubject,
            topics: plan.topics,
            searchQueries: plan.searchQueries,
            sections: plan.sections,
          },
        }),
      });
      if (!res.ok || !res.body) {
        const j = await res.json().catch(() => null);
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
        buf += dec.decode(value, { stream: true });
        const lines = buf.split("\n");
        buf = lines.pop() ?? "";
        for (const l of lines) {
          if (!l.trim()) continue;
          const ev = JSON.parse(l) as ProgressEvent;
          setEvents((e) => [...e, ev]);
          if (ev.type === "stage") setCounters(ev.counters);
          else if (ev.type === "report") finalReport = ev.report;
          else if (ev.type === "error") setLiveErr(ev.error);
        }
      }
      if (finalReport) {
        setReport(finalReport);
        setPhase("done");
      } else {
        setPhase("error");
      }
    } catch (e) {
      setLiveErr(
        c.signal.aborted
          ? { code: "CANCELLED", message: "Research cancelled." }
          : { code: "NETWORK_ERROR", message: e instanceof Error ? e.message : "Research failed" },
      );
      setPhase("error");
    } finally {
      submitting.current = false;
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
      <AppLeftSidebar />

      <main className="mx-auto w-full max-w-[980px] flex-1 px-4 py-10 sm:px-6">
        {phase === "loading" ? (
          <div className="rounded-xl border bg-aw-surface/90 p-8 backdrop-blur-md">
            <p className="flex items-center gap-3 text-[16px] text-aw-muted">
              <Loader2 size={20} className="animate-spin text-aw-accent" />
              <span>Restoring saved report from local storage…</span>
            </p>
          </div>
        ) : (
          <article>
            <Reveal>
              <p className="font-aw-mono text-[14px] text-aw-muted">
                {[url, ...(base.extraUrls ?? [])].filter(Boolean).join("  ·  ")}
              </p>
              <h1 className="mt-2 text-[32px] font-medium leading-tight tracking-[-0.03em] sm:text-[42px]">
                {mock && question ? question : `Research Plan: ${plan.targetSubject || host || "New Research"}`}
              </h1>
              {mock && (
                <p className="mt-2 inline-block rounded-md border border-aw-accent/45 bg-aw-surface/80 px-2.5 py-1 font-aw-mono text-[13px] text-aw-accent">
                  Development mock mode · sample data · zero external requests
                </p>
              )}
            </Reveal>

            {phase === "plan" && (
              <Reveal delayMs={60}>
                <PlanEditor base={base} plan={plan} setPlan={setPlan} mock={mock} onStart={start} onSwitchMode={handleSwitchMode} />
              </Reveal>
            )}

            {phase === "error" && (() => {
              const friendly = humanizeResearchError(liveErr?.code ?? "", liveErr?.message ?? "");
              return (
                <Reveal>
                  <div role="alert" className="mt-8 space-y-4 rounded-xl border border-aw-accent/55 bg-aw-surface/92 p-6 backdrop-blur-md">
                    <div>
                      <p className="text-[18px] font-medium text-aw-fg">{friendly.headline}</p>
                      <p className="mt-1 text-[14px] text-aw-muted">
                        Your research draft and edited plan have been preserved. Choose how you would like to recover below.
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2.5 text-[14px] text-aw-fg">
                      {!savedId && !mock && (
                        <>
                          <button
                            type="button"
                            onClick={() => void startLive(lastAnswers)}
                            className="inline-flex h-10 items-center gap-2 rounded-md bg-aw-accent px-4 font-medium text-white transition-colors hover:bg-aw-accent-hover"
                          >
                            <RefreshCw size={15} />
                            <span>Retry collection</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => void startLive(lastAnswers, { forceExternal: true })}
                            className="inline-flex h-10 items-center gap-2 rounded-md border bg-aw-bg px-4 font-medium hover:bg-aw-elevated"
                          >
                            <Search size={15} className="text-aw-accent" />
                            <span>Search alternative sources</span>
                          </button>
                        </>
                      )}
                      {!savedId && (
                        <button
                          type="button"
                          onClick={() => setPhase("plan")}
                          className="h-10 rounded-md border bg-aw-bg px-4 hover:bg-aw-elevated"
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
                      <details className="rounded-lg border bg-aw-bg/50 px-4 py-2.5 text-[12px] text-aw-muted">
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
                  className="mt-8 space-y-6 rounded-xl border bg-aw-surface/90 p-6 shadow-xl shadow-black/15 backdrop-blur-md sm:p-7"
                  aria-live="polite"
                >
                  {/* Primary Friendly Stage Indicator */}
                  <div className="flex flex-wrap items-center justify-between gap-4">
                    <div className="flex items-center gap-3">
                      <span className="relative flex h-3.5 w-3.5 items-center justify-center">
                        <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-aw-accent opacity-45" />
                        <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-aw-accent" />
                      </span>
                      <Loader2 size={20} className="animate-spin text-aw-accent" />
                      <h2 className="text-[20px] font-medium text-aw-fg">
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
                      className="h-10 rounded-md border bg-aw-bg/85 px-4 text-[14px] font-medium text-aw-fg transition-colors hover:bg-aw-elevated"
                    >
                      Cancel research
                    </button>
                  </div>

                  {/* Clean Headline Progress Metrics */}
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="flex items-center gap-3 rounded-lg border bg-aw-bg/55 px-4 py-3">
                      <Globe size={19} className="shrink-0 text-aw-accent" />
                      <div>
                        <p className="text-[12px] uppercase tracking-wider text-aw-muted">Website pages analysed</p>
                        <p className="font-aw-mono text-[18px] font-medium text-aw-fg">
                          {mock ? Math.min(step, 3) : counters?.pagesRetrieved ?? 0}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-3 rounded-lg border bg-aw-bg/55 px-4 py-3">
                      <FileText size={19} className="shrink-0 text-aw-accent" />
                      <div>
                        <p className="text-[12px] uppercase tracking-wider text-aw-muted">Sources collected</p>
                        <p className="font-aw-mono text-[18px] font-medium text-aw-fg">
                          {mock ? Math.min(step + 1, 4) : counters?.sources ?? 0}
                        </p>
                      </div>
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
                          className={`flex items-center gap-3 rounded-lg border px-3.5 py-2.5 text-[15px] transition-colors ${
                            active
                              ? "border-aw-accent/55 bg-aw-bg text-aw-fg"
                              : done
                                ? "bg-aw-elevated/55 text-aw-fg/90"
                                : "bg-aw-bg/30 text-aw-muted opacity-65"
                          }`}
                        >
                          <span
                            className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] ${
                              done
                                ? "bg-aw-accent/20 text-aw-accent"
                                : active
                                  ? "border border-aw-accent text-aw-accent"
                                  : "border border-aw-border text-aw-muted"
                            }`}
                          >
                            {done ? <Check size={12} /> : idx + 1}
                          </span>
                          <span className="font-medium">{item.label}</span>
                        </li>
                      );
                    })}
                  </ol>

                  {/* Category B: Calm Recoverable Provider Status Notice (Never Raw Technical Source Errors) */}
                  {!mock && recoverableNotices.length > 0 && (
                    <div className="rounded-lg border bg-aw-bg/55 px-4 py-2.5 text-[14px] text-aw-muted">
                      {recoverableNotices.slice(-2).map((msg, i) => (
                        <p key={i}>{msg}</p>
                      ))}
                    </div>
                  )}

                  {/* Optional Collapsed Research Details (API Usage & Internal Non-Critical Logs) */}
                  {!mock && (counters || technicalLogs.length > 0) && (
                    <details className="rounded-lg border bg-aw-bg/45 px-4 py-2.5 text-[13px] text-aw-muted">
                      <summary className="flex cursor-pointer list-none items-center justify-between font-medium text-aw-fg">
                        <span>Research Details</span>
                        <ChevronDown size={16} className="text-aw-muted" />
                      </summary>
                      <div className="mt-3 space-y-2 border-t pt-3">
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
