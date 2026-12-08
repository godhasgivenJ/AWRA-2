"use client";
import { ChevronDown, KeyRound } from "lucide-react";
import { useEffect, useState } from "react";
import { formatReportDate } from "@/lib/awra/doc";
import type { GenerationTelemetry } from "@/lib/awra/schema";
import { loadAccessToken, saveAccessToken } from "@/lib/awra/settings";
import { listSavedReports } from "@/lib/awra/storage";

type P = {
  id: string;
  label: string;
  role: string;
  configured: boolean;
  eligible?: boolean;
  model?: string;
  note?: string;
  statusLabel?: string;
  availability?: string;
  lastAttemptAt?: string;
  lastSuccessAt?: string;
  lastFailureAt?: string;
  lastOutcome?: string;
  latencyMs?: number;
  lastFailureLatencyMs?: number;
  errorCategory?: string;
  cooldownUntil?: string;
  cooldownSeconds?: number;
  liveTested?: boolean;
};

type Payload = {
  freeTierOnly: boolean;
  liveResearchEnabled: boolean;
  accessTokenRequired?: boolean;
  isServerless?: boolean;
  instanceStartedAt?: string;
  preferredAiProvider: { id: string; label: string; model?: string } | null;
  budgets?: Record<"quick" | "standard" | "deep", { pages: number; searches: number; aiAttempts: number; pdfs: number }>;
  providers: P[];
};

type LatestReportExecution = {
  reportTitle: string;
  generatedAt: string;
  telemetry: GenerationTelemetry;
};

function badgeTone(status: string, availability?: string): string {
  if (availability === "operational" || status.startsWith("Operational") || status === "Available") {
    return "border-emerald-500/40 bg-emerald-500/10 text-emerald-500";
  }
  if (availability === "processing") return "border-sky-500/40 bg-sky-500/10 text-sky-400";
  if (availability === "configured" || status === "Configured" || status.startsWith("Configured")) {
    return "border-aw-border bg-aw-surface text-aw-fg";
  }
  if (availability === "unknown_instance") {
    return "border-aw-border bg-aw-surface/70 text-aw-muted";
  }
  if (availability === "rate_limited" || availability === "cooling_down" || availability === "invalid_response") {
    return "border-amber-500/40 bg-amber-500/10 text-aw-fg";
  }
  if (availability === "config_error" || availability === "unavailable") {
    return "border-red-500/40 bg-red-500/10 text-red-400";
  }
  return "border-aw-border/70 bg-aw-bg/60 text-aw-muted";
}

function summarizeModels(t: GenerationTelemetry): string {
  if (t.contributingModels.length > 0) {
    return t.contributingModels
      .map((m) =>
        m.respondingModel && m.respondingModel !== m.requestedModel
          ? `${m.provider} · ${m.requestedModel} (${m.respondingModel})`
          : `${m.provider} · ${m.requestedModel}`,
      )
      .join(" + ");
  }
  if (t.primaryProvider) {
    return `${t.primaryProvider}${t.primaryRequestedModel ? ` · ${t.primaryRequestedModel}` : ""}`;
  }
  return "None (evidence-only output)";
}

export function ProviderStatus() {
  const [data, setData] = useState<Payload | null>(null);
  const [failed, setFailed] = useState(false);
  const [token, setToken] = useState("");
  const [tokenSaved, setTokenSaved] = useState(false);
  const [latestExecution, setLatestExecution] = useState<LatestReportExecution | null>(null);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- hydrate session-only deployment token
    setToken(loadAccessToken());
    const ctl = new AbortController();
    fetch("/api/awra/providers", { signal: ctl.signal })
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((j: Payload) => setData(j))
      .catch((e) => {
        if (!ctl.signal.aborted) {
          void e;
          setFailed(true);
        }
      });
    // Browser-local historical report execution lookup (zero external probes or network requests)
    listSavedReports({ sort: "updated" })
      .then((reports) => {
        if (ctl.signal.aborted) return;
        const withTelemetry = reports.find((r) => r.doc.report.generationTelemetry);
        if (withTelemetry?.doc.report.generationTelemetry) {
          setLatestExecution({
            reportTitle: withTelemetry.title,
            generatedAt: withTelemetry.doc.report.generationTelemetry.generatedAt,
            telemetry: withTelemetry.doc.report.generationTelemetry,
          });
        }
      })
      .catch(() => {});
    return () => ctl.abort();
  }, []);

  if (failed) return <p className="sm:col-span-2 text-aw-accent">Could not read server provider configuration.</p>;
  if (!data) return null;

  const detailNotes = data.providers.filter((p) => p.note || p.cooldownSeconds || p.latencyMs);

  return (
    <div className="space-y-3 sm:col-span-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[15px] font-medium text-aw-fg">
          Server Providers <span className="text-[13px] font-normal text-aw-muted">(configuration status · zero probe requests)</span>
        </p>
        <span className="font-aw-mono text-[12px] text-aw-muted">
          {data.liveResearchEnabled ? "Live research: enabled" : "Live research: disabled (demo mode)"}
          {data.accessTokenRequired ? " · token required" : ""}
        </span>
      </div>

      <p className="text-[13px] text-aw-muted">
        Active routing priority:{" "}
        <span className="font-aw-mono text-aw-fg">
          {data.preferredAiProvider
            ? `${data.preferredAiProvider.label}${data.preferredAiProvider.model ? ` (${data.preferredAiProvider.model})` : ""}`
            : "None configured"}
        </span>
        {data.freeTierOnly && " · Free-tier-only enforced"}
      </p>

      {data.accessTokenRequired && (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-aw-accent/45 bg-aw-bg/60 px-3 py-2.5">
          <KeyRound size={15} className="shrink-0 text-aw-accent" />
          <label htmlFor="awra-access-token" className="text-[13px] font-medium text-aw-fg">
            Deployment Access Token
          </label>
          <input
            id="awra-access-token"
            type="password"
            value={token}
            onChange={(e) => {
              setToken(e.target.value);
              saveAccessToken(e.target.value);
              setTokenSaved(true);
              setTimeout(() => setTokenSaved(false), 1500);
            }}
            placeholder="Session token for live research"
            autoComplete="off"
            className="h-8 min-w-[180px] flex-1 rounded border bg-aw-surface px-2.5 font-aw-mono text-[12px] text-aw-fg outline-none focus:border-aw-muted"
          />
          {tokenSaved && <span className="text-[12px] text-aw-accent">Saved for session</span>}
        </div>
      )}

      <ul className="grid gap-2 sm:grid-cols-2">
        {data.providers.map((p) => {
          const status =
            p.statusLabel ||
            (p.configured ? (p.liveTested ? "Operational" : "Configured, not yet attempted") : "Not configured");
          const metaParts: string[] = [];
          if (p.model) metaParts.push(p.model);
          if (p.eligible !== false && typeof p.cooldownSeconds === "number" && p.cooldownSeconds > 0) {
            metaParts.push(`${p.cooldownSeconds}s cooldown`);
          }
          if (p.eligible !== false && typeof p.latencyMs === "number") {
            metaParts.push(`ok ${p.latencyMs}ms`);
          } else if (p.eligible !== false && p.lastFailureAt && typeof p.lastFailureLatencyMs === "number") {
            metaParts.push(`failed ${p.lastFailureLatencyMs}ms`);
          }
          return (
            <li key={p.id} className="rounded-md border bg-aw-bg/50 px-3 py-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[14px] font-medium text-aw-fg">
                  {p.label} <span className="font-normal text-[12px] text-aw-muted">· {p.role}</span>
                </span>
                <span className={`shrink-0 rounded border px-2 py-0.5 font-aw-mono text-[11px] ${badgeTone(status, p.availability)}`}>
                  {status}
                </span>
              </div>
              {metaParts.length > 0 && (
                <p className="mt-1 truncate font-aw-mono text-[12px] text-aw-muted">
                  {metaParts.join(" · ")}
                </p>
              )}
              {p.lastOutcome &&
                p.availability !== "operational" &&
                p.availability !== "configured" &&
                p.availability !== "unknown_instance" && (
                <p className="mt-0.5 truncate text-[11.5px] text-aw-muted/90" title={p.lastOutcome}>
                  {p.lastOutcome}
                </p>
              )}
            </li>
          );
        })}
      </ul>

      {latestExecution && (
        <div className="rounded-md border bg-aw-bg/45 px-3 py-2.5 text-[12.5px]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-medium text-aw-fg">Latest saved report execution</p>
            <span className="font-aw-mono text-[11px] text-aw-muted">
              Historical browser record · not live provider availability
            </span>
          </div>
          <p className="mt-1 truncate text-aw-muted" title={latestExecution.reportTitle}>
            Report: <span className="text-aw-fg">{latestExecution.reportTitle}</span>
          </p>
          <p className="mt-0.5 font-aw-mono text-[11.5px] text-aw-fg">
            AI model: {summarizeModels(latestExecution.telemetry)}
          </p>
          <p className="mt-0.5 font-aw-mono text-[11.5px] text-aw-muted">
            Search:{" "}
            {latestExecution.telemetry.researchProviders.searchProvidersUsed.length
              ? latestExecution.telemetry.researchProviders.searchProvidersUsed.join(", ")
              : "None"}{" "}
            · AI requests: {latestExecution.telemetry.totalAiRequests} ({latestExecution.telemetry.successfulAiRequests} ok,{" "}
            {latestExecution.telemetry.failedAiRequests} failed) · {formatReportDate(latestExecution.generatedAt)} {latestExecution.generatedAt.slice(11, 16)} UTC
          </p>
        </div>
      )}

      <details className="rounded-md border bg-aw-bg/45 px-3 py-2 text-[13px] text-aw-muted">
        <summary className="flex cursor-pointer list-none items-center justify-between font-medium text-aw-fg">
          <span>Details &amp; Per-Report Budgets</span>
          <ChevronDown size={15} className="text-aw-muted" />
        </summary>
        <div className="mt-2.5 space-y-2 border-t pt-2.5">
          {data.budgets && (
            <p className="font-aw-mono text-[12px]">
              Free-tier caps — Quick: {data.budgets.quick.pages}p / {data.budgets.quick.searches}s / {data.budgets.quick.aiAttempts} AI · Standard: {data.budgets.standard.pages}p / {data.budgets.standard.searches}s / {data.budgets.standard.aiAttempts} AI · Deep: {data.budgets.deep.pages}p / {data.budgets.deep.searches}s / {data.budgets.deep.aiAttempts} AI
            </p>
          )}
          {detailNotes.length > 0 && (
            <ul className="space-y-1 text-[12px]">
              {detailNotes.map((p) => (
                <li key={p.id}>
                  <span className="font-medium text-aw-fg">{p.label}:</span> {p.note ?? `Healthy (${p.latencyMs}ms)`}
                </li>
              ))}
            </ul>
          )}
          <p className="text-[12px] opacity-80">
            {data.isServerless
              ? "Serverless runtime detected: in-memory provider status applies only to this server instance and resets across cold starts. Per-report execution telemetry is persisted separately with each saved report."
              : "Status reflects server environment configuration and circuit-breaker health from real requests only. API keys remain strictly server-side."}
          </p>
        </div>
      </details>
    </div>
  );
}
