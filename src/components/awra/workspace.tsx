"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Loader2 } from "lucide-react";
import { buildPlan } from "@/lib/awra/modes";
import { buildMockReport, MOCK_REPORT } from "@/lib/awra/mock-report";
import { TIMELINE } from "@/lib/awra/mock";
import type { Counters, Plan, ProgressEvent, Report, RequestInput, Stage } from "@/lib/awra/schema";
import { getSavedReport, type SavedReport } from "@/lib/awra/storage";
import { AppHeader, AppRightSidebar } from "./app-shell";
import { useAwraShell } from "./awra-root";
import { PlanEditor } from "./plan-editor";
import { ReportWorkspace } from "./report-workspace";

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

/** Setup → live/mock progress → structured report workspace, or local recovery via ?id=... */
export function Workspace() {
  const sp = useSearchParams();
  const { setActivity } = useAwraShell();
  const savedId = sp.get("id") || "";
  const mock = sp.get("mock") === "1" || (!sp.get("url") && !savedId);
  const url = sp.get("url") || "https://acme.example";
  const question = sp.get("q") || "";
  const host = url.replace(/^https?:\/\//, "").split("/")[0];

  const base = useMemo<RequestInput>(() => ({
    url,
    question,
    mode: (sp.get("mode") || "website_summary") as RequestInput["mode"],
    depth: (sp.get("depth") || "standard") as RequestInput["depth"],
    citation: (sp.get("cite") || "key") as RequestInput["citation"],
    reportLength: (sp.get("len") || "standard") as RequestInput["reportLength"],
    customLength: sp.get("clen") || "",
    external: sp.get("ext") !== "0",
    pdf: sp.get("pdf") !== "0",
    language: sp.get("lang") || "English",
    tone: sp.get("tone") || "Neutral",
    extraUrls: (sp.get("x") || "").split(/[\s,]+/).filter(Boolean).slice(0, 2),
  }), [sp, url, question]);

  const [plan, setPlan] = useState<Plan>(() => buildPlan(base));
  const [phase, setPhase] = useState<"loading" | "plan" | "running" | "done" | "error">(savedId ? "loading" : "plan");
  useEffect(() => {
    if (!savedId) setPlan(buildPlan(base));
  }, [base, savedId]);

  const [step, setStep] = useState(0);
  const [events, setEvents] = useState<ProgressEvent[]>([]);
  const [counters, setCounters] = useState<Counters | null>(null);
  const [liveErr, setLiveErr] = useState("");
  const [report, setReport] = useState<Report | null>(null);
  const [savedRecord, setSavedRecord] = useState<SavedReport | undefined>(undefined);
  const ctl = useRef<AbortController | null>(null);
  const submitting = useRef(false);

  // Sync real research progress stages with the animated ASCII forest background
  const lastStageEvent = [...events].reverse().find((e) => e.type === "stage");
  useEffect(() => {
    if (phase !== "running") {
      setActivity({ active: false, stageIndex: 0 });
      return;
    }
    if (mock) {
      setActivity({ active: true, stageIndex: step + 1, stageLabel: TIMELINE[Math.min(step, TIMELINE.length - 1)]?.label });
    } else if (lastStageEvent && lastStageEvent.type === "stage") {
      const idx = Math.max(0, STAGE_ORDER.indexOf(lastStageEvent.stage));
      setActivity({ active: true, stageIndex: idx + 1, stageLabel: lastStageEvent.label });
    } else {
      setActivity({ active: true, stageIndex: 1, stageLabel: "Starting" });
    }
  }, [phase, mock, step, lastStageEvent, setActivity]);

  useEffect(() => () => setActivity({ active: false, stageIndex: 0 }), [setActivity]);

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
        setLiveErr("Saved report was not found in this browser's local storage.");
        setPhase("error");
      }
    });
    return () => { active = false; };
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

  async function startLive(answers: Record<string, string>) {
    if (submitting.current || phase === "running") return;
    submitting.current = true;
    setPhase("running");
    setEvents([]);
    setCounters(null);
    setLiveErr("");
    setSavedRecord(undefined);
    const c = new AbortController();
    ctl.current = c;
    let finalReport: Report | null = null;
    try {
      const res = await fetch("/api/awra/research", {
        method: "POST",
        signal: c.signal,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ...base,
          answers,
          plan: { objective: plan.objective, topics: plan.topics, searchQueries: plan.searchQueries, sections: plan.sections },
        }),
      });
      if (!res.ok || !res.body) {
        const j = await res.json().catch(() => null);
        throw new Error(j?.error?.message ?? `Request failed (${res.status})`);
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
          else if (ev.type === "error") setLiveErr(ev.error.message);
        }
      }
      if (finalReport) {
        setReport(finalReport);
        setPhase("done");
      } else {
        setPhase("error");
      }
    } catch (e) {
      setLiveErr(c.signal.aborted ? "Research cancelled." : e instanceof Error ? e.message : "Research failed");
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

  if (phase === "done" && report) {
    const isMockReport = sp.get("mock") === "1" || report.id === MOCK_REPORT.id || report.id.startsWith("rpt_mock");
    return (
      <ReportWorkspace
        key={report.id}
        report={report}
        saved={savedRecord}
        mock={isMockReport}
        host={savedRecord?.primaryDomain || host}
        autoRetryOnOpen={sp.get("retry") === "1"}
      />
    );
  }

  return (
    <div className="flex min-h-screen flex-col">
      <AppHeader />
      <AppRightSidebar />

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
            <p className="font-aw-mono text-[14px] text-aw-muted">
              {[url, ...(base.extraUrls ?? [])].join("  ·  ")}
            </p>
            <h1 className="mt-2 text-[32px] font-medium leading-tight tracking-[-0.03em] sm:text-[42px]">
              {mock && question ? question : `Research Plan: ${host}`}
            </h1>
            {mock && (
              <p className="mt-2 inline-block rounded-md border border-aw-accent/50 bg-aw-surface/80 px-2.5 py-1 font-aw-mono text-[13px] text-aw-accent">
                Development mock mode · sample data · zero external requests
              </p>
            )}

            {phase === "plan" && <PlanEditor base={base} plan={plan} setPlan={setPlan} mock={mock} onStart={start} />}

            {phase === "error" && (
              <div role="alert" className="mt-8 space-y-4 rounded-xl border border-aw-accent/60 bg-aw-surface/92 p-6 backdrop-blur-md">
                <p className="text-[17px] font-medium text-aw-accent">{liveErr || "Research did not complete."}</p>
                <div className="flex flex-wrap items-center gap-3 text-[15px] text-aw-fg">
                  {!savedId && (
                    <button
                      type="button"
                      onClick={() => setPhase("plan")}
                      className="h-10 rounded-md border bg-aw-bg px-4 hover:bg-aw-elevated"
                    >
                      Return to plan
                    </button>
                  )}
                  <Link href="/awra/workspace?mock=1" className="inline-flex h-10 items-center rounded-md border bg-aw-bg px-4 hover:bg-aw-elevated">
                    Open mock preview
                  </Link>
                  <Link href="/awra/history" className="px-2 text-aw-muted underline hover:text-aw-fg">
                    View history
                  </Link>
                  <Link href="/awra" className="px-2 text-aw-muted underline hover:text-aw-fg">
                    Start over
                  </Link>
                </div>
              </div>
            )}

            {phase === "running" && (
              <div
                className="mt-8 space-y-4 rounded-xl border bg-aw-surface/88 p-6 backdrop-blur-md"
                aria-live="polite"
              >
                <div className="flex items-center gap-3 text-[18px] font-medium">
                  <Loader2 size={21} className="animate-spin text-aw-accent" />
                  <span>
                    {mock
                      ? TIMELINE[Math.min(step, TIMELINE.length - 1)].label
                      : lastStageEvent?.type === "stage"
                        ? lastStageEvent.label
                        : "Starting research"}
                    …
                  </span>
                </div>

                {!mock && counters && (
                  <p className="font-aw-mono text-[14px] text-aw-muted">
                    Pages {counters.pagesRetrieved}/{counters.pagesAttempted} read · {counters.pagesDiscovered} discovered · {counters.sources} sources · Searches {counters.used.search}/{counters.limits.search} · AI {counters.used.ai}/{counters.limits.ai}
                  </p>
                )}

                {mock && (
                  <ol className="grid gap-2 sm:grid-cols-2">
                    {TIMELINE.map((t, idx) => (
                      <li
                        key={t.label}
                        className={`rounded-md border px-3 py-2 text-[14px] ${
                          idx < step
                            ? "border-aw-accent/40 bg-aw-elevated/70 text-aw-fg"
                            : idx === step
                              ? "border-aw-accent bg-aw-bg text-aw-fg"
                              : "bg-aw-bg/40 text-aw-muted opacity-60"
                        }`}
                      >
                        <p className="font-medium">{t.label}</p>
                        <p className="font-aw-mono text-[12px] text-aw-muted">{t.detail}</p>
                      </li>
                    ))}
                  </ol>
                )}

                {!mock &&
                  events
                    .filter((e) => e.type === "warning")
                    .slice(-3)
                    .map((e, i) => e.type === "warning" && (
                      <p key={i} className="text-[14px] text-aw-accent">
                        Warning: {e.message}
                      </p>
                    ))}

                <div className="pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      if (mock) {
                        setLiveErr("Mock research preview cancelled.");
                        setPhase("error");
                      } else {
                        ctl.current?.abort();
                      }
                    }}
                    className="h-10 rounded-md border bg-aw-bg px-4 text-[15px] hover:bg-aw-elevated"
                  >
                    Cancel research
                  </button>
                </div>
              </div>
            )}
          </article>
        )}
      </main>
    </div>
  );
}
