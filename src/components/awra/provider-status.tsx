"use client";
import { ChevronDown, KeyRound } from "lucide-react";
import { useEffect, useState } from "react";
import { loadAccessToken, saveAccessToken } from "@/lib/awra/settings";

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
  preferredAiProvider: { id: string; label: string; model?: string } | null;
  budgets?: Record<"quick" | "standard" | "deep", { pages: number; searches: number; aiAttempts: number; pdfs: number }>;
  providers: P[];
};

function badgeTone(status: string): string {
  if (status === "Available") return "border-emerald-500/40 bg-emerald-500/10 text-emerald-500";
  if (status === "Configured" || status === "Not yet tested") return "border-aw-border bg-aw-surface text-aw-fg";
  if (status === "Cooling down") return "border-amber-500/40 bg-amber-500/10 text-aw-fg";
  return "border-aw-border/70 bg-aw-bg/60 text-aw-muted";
}

export function ProviderStatus() {
  const [data, setData] = useState<Payload | null>(null);
  const [failed, setFailed] = useState(false);
  const [token, setToken] = useState("");
  const [tokenSaved, setTokenSaved] = useState(false);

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
            (p.configured ? (p.liveTested ? "Available" : "Not yet tested") : "Not configured");
          return (
            <li key={p.id} className="rounded-md border bg-aw-bg/50 px-3 py-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[14px] font-medium text-aw-fg">
                  {p.label} <span className="font-normal text-[12px] text-aw-muted">· {p.role}</span>
                </span>
                <span className={`shrink-0 rounded border px-2 py-0.5 font-aw-mono text-[11px] ${badgeTone(status)}`}>
                  {status}
                </span>
              </div>
              {p.model && (
                <p className="mt-1 truncate font-aw-mono text-[12px] text-aw-muted">
                  {p.model}
                  {p.eligible !== false && p.liveTested && typeof p.latencyMs === "number" ? ` · ${p.latencyMs}ms` : ""}
                </p>
              )}
            </li>
          );
        })}
      </ul>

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
            Status reflects server environment configuration and circuit-breaker health from real requests only. API keys remain strictly server-side.
          </p>
        </div>
      </details>
    </div>
  );
}
