"use client";
import { useEffect, useState } from "react";

type P = {
  id: string;
  label: string;
  role: string;
  configured: boolean;
  model?: string;
  note?: string;
  availability?: string;
  latencyMs?: number;
  cooldownSeconds?: number;
};
type Payload = {
  freeTierOnly: boolean;
  liveResearchEnabled: boolean;
  accessTokenRequired?: boolean;
  preferredAiProvider: { id: string; label: string; model?: string } | null;
  budgets?: Record<"quick" | "standard" | "deep", { pages: number; searches: number; aiAttempts: number; pdfs: number }>;
  providers: P[];
};

export function ProviderStatus() {
  const [data, setData] = useState<Payload | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const ctl = new AbortController();
    fetch("/api/awra/providers", { signal: ctl.signal })
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((j: Payload) => setData(j))
      .catch((e) => { if (!ctl.signal.aborted) { void e; setFailed(true); } });
    return () => ctl.abort();
  }, []);

  if (failed) return <p className="sm:col-span-2 text-aw-accent">Could not read server provider configuration.</p>;
  if (!data) return null;

  return (
    <div className="space-y-2.5 sm:col-span-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-aw-fg">
          Server providers <span className="text-aw-muted">(configuration only — not yet live-tested)</span>
        </p>
        <span className="font-aw-mono text-[10px] text-aw-muted">
          {data.liveResearchEnabled ? "Live research: enabled" : "Live research: disabled (demo mode)"}
          {data.accessTokenRequired ? " · token required" : ""}
        </span>
      </div>

      <p className="text-[11px] text-aw-muted">
        Preferred AI provider:{" "}
        <span className="font-aw-mono text-aw-fg">
          {data.preferredAiProvider
            ? `${data.preferredAiProvider.label}${data.preferredAiProvider.model ? ` (${data.preferredAiProvider.model})` : ""}`
            : "None configured"}
        </span>
        {data.freeTierOnly && " · Free-tier-only enforced"}
      </p>

      <ul className="grid gap-1.5 sm:grid-cols-2">
        {data.providers.map((p) => (
          <li key={p.id} className="rounded border bg-aw-bg/40 px-2.5 py-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-aw-fg">
                {p.label} <span className="text-aw-muted">· {p.role}</span>
              </span>
              <span className={p.configured ? "text-aw-fg" : "text-aw-muted"}>
                {p.configured
                  ? p.availability && p.availability !== "healthy"
                    ? p.availability.replace(/_/g, " ")
                    : `Ready${p.latencyMs ? ` · ${p.latencyMs}ms` : ""}`
                  : p.availability === "unconfirmed_skipped"
                    ? "Skipped"
                    : "Not configured"}
              </span>
            </div>
            {p.model && <p className="mt-0.5 truncate font-aw-mono text-[10px] text-aw-muted">Model: {p.model}</p>}
            {p.note && <p className="mt-0.5 text-[10px] text-aw-accent">{p.note}</p>}
          </li>
        ))}
      </ul>

      {data.budgets && (
        <div className="rounded border bg-aw-bg/40 px-2.5 py-1.5 font-aw-mono text-[10px] text-aw-muted">
          Free-tier per-report caps — Quick: {data.budgets.quick.pages}p / {data.budgets.quick.searches}s / {data.budgets.quick.aiAttempts} AI · Standard: {data.budgets.standard.pages}p / {data.budgets.standard.searches}s / {data.budgets.standard.aiAttempts} AI · Deep: {data.budgets.deep.pages}p / {data.budgets.deep.searches}s / {data.budgets.deep.aiAttempts} AI
        </div>
      )}

      <p className="text-[11px] opacity-75">
        Checking status makes zero external API calls. API keys remain server-side in environment variables.
      </p>
    </div>
  );
}
