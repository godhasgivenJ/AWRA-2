"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ChevronRight, History, Link2, Loader2, Plus, Settings2 } from "lucide-react";
import { buildPlan } from "@/lib/awra/modes";
import { buildMockReport, MOCK_REPORT } from "@/lib/awra/mock-report";
import { TIMELINE } from "@/lib/awra/mock";
import type { Counters, Plan, ProgressEvent, Report, RequestInput } from "@/lib/awra/schema";
import { getSavedReport, type SavedReport } from "@/lib/awra/storage";
import { PlanEditor } from "./plan-editor";
import { ReportWorkspace } from "./report-workspace";
import { ThemeToggle } from "./theme-toggle";
import { Wordmark } from "./wordmark";

/** Setup → live/mock progress → structured report workspace, or local recovery via ?id=... */
export function Workspace() {
  const sp = useSearchParams();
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
      if (finalReport) { setReport(finalReport); setPhase("done"); }
      else setPhase("error");
    } catch (e) {
      setLiveErr(c.signal.aborted ? "Research cancelled." : e instanceof Error ? e.message : "Research failed");
      setPhase("error");
    } finally {
      submitting.current = false;
    }
  }
  const start = (answers: Record<string, string>) => {
    if (mock) { setStep(0); setPhase("running"); }
    else void startLive(answers);
  };

  if (phase === "done" && report) {
    const isMockReport = sp.get("mock") === "1" || report.id === MOCK_REPORT.id || report.id.startsWith("rpt_mock");
    return <ReportWorkspace key={report.id} report={report} saved={savedRecord} mock={isMockReport} host={savedRecord?.primaryDomain || host} />;
  }
  const last = [...events].reverse().find((e) => e.type === "stage");
  return (
    <div className="flex h-screen flex-col overflow-hidden text-sm">
      <header className="flex h-10 shrink-0 items-center gap-1 border-b px-2">
        <Wordmark /><ChevronRight size={12} className="mx-1 text-aw-muted" />
        <span className="flex min-w-0 items-center gap-1.5 truncate font-aw-mono text-xs text-aw-muted"><Link2 size={12} />{savedId ? "Saved report" : host}</span>
        <div className="ml-auto flex items-center gap-1">
          <Link href="/awra" className="flex h-7 items-center gap-1 rounded px-2 text-xs text-aw-muted hover:bg-aw-elevated"><Plus size={13} />New research</Link>
          <Link href="/awra/history" className="flex h-7 items-center gap-1 rounded px-2 text-xs text-aw-muted hover:bg-aw-elevated"><History size={13} /><span className="hidden sm:inline">History</span></Link>
          <Link href="/awra/settings" className="flex h-7 items-center justify-center rounded px-1.5 text-xs text-aw-muted hover:bg-aw-elevated" aria-label="Settings"><Settings2 size={13} /></Link>
          <ThemeToggle />
        </div>
      </header>
      <main className="min-h-0 flex-1 overflow-y-auto">
        <article className="mx-auto max-w-2xl px-6 py-10">
          {phase === "loading" ? (
            <p className="flex items-center gap-2 text-xs text-aw-muted"><Loader2 size={13} className="animate-spin" />Restoring saved report from local storage…</p>
          ) : (
            <>
              <p className="font-aw-mono text-[11px] text-aw-muted">{url}</p>
              <h1 className="mt-2 text-3xl font-medium leading-tight tracking-[-0.03em]">{mock && question ? question : `Research: ${host}`}</h1>
              {mock && <p className="mt-2 text-[11px] text-aw-accent">Development mock mode · sample data · no external requests</p>}
              {phase === "plan" && <PlanEditor base={base} plan={plan} setPlan={setPlan} mock={mock} onStart={start} />}
              {phase === "error" && (
                <div role="alert" className="mt-8 space-y-2 text-sm text-aw-accent">
                  <p>{liveErr || "Research did not complete."}</p>
                  <div className="flex flex-wrap items-center gap-3 text-xs text-aw-fg">
                    {!savedId && <button type="button" onClick={() => setPhase("plan")} className="rounded border px-2.5 py-1 hover:bg-aw-elevated">Return to plan</button>}
                    <Link href="/awra/workspace?mock=1" className="rounded border px-2.5 py-1 hover:bg-aw-elevated">Open mock preview</Link>
                    <Link href="/awra/history" className="underline text-aw-muted hover:text-aw-fg">View history</Link>
                    <Link href="/awra" className="underline text-aw-muted hover:text-aw-fg">Start over</Link>
                  </div>
                </div>
              )}
              {phase === "running" && (
                <div className="mt-8 space-y-2 text-xs" aria-live="polite">
                  <p className="flex items-center gap-2"><Loader2 size={13} className="animate-spin" />{mock ? TIMELINE[Math.min(step, TIMELINE.length - 1)].label : last?.type === "stage" ? last.label : "Starting"}…</p>
                  {!mock && counters && <p className="font-aw-mono text-[11px] text-aw-muted">pages {counters.pagesRetrieved}/{counters.pagesAttempted} read · {counters.pagesDiscovered} discovered · {counters.sources} sources · searches {counters.used.search}/{counters.limits.search} · AI {counters.used.ai}/{counters.limits.ai}</p>}
                  {!mock && events.filter((e) => e.type === "warning").slice(-3).map((e, i) => e.type === "warning" && <p key={i} className="text-aw-accent">Warning: {e.message}</p>)}
                  <button
                    type="button"
                    onClick={() => {
                      if (mock) { setLiveErr("Mock research preview cancelled."); setPhase("error"); }
                      else ctl.current?.abort();
                    }}
                    className="rounded border px-2 py-1 hover:bg-aw-elevated"
                  >
                    Cancel research
                  </button>
                </div>
              )}
            </>
          )}
        </article>
      </main>
    </div>
  );
}
