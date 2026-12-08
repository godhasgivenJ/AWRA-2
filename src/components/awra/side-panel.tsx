"use client";
import { ChevronDown, ExternalLink } from "lucide-react";
import { Fragment, useState } from "react";
import {
  filterSources,
  formatReportDate,
  isEvidenceOnlyReport,
  safeHref,
  STATUS_LABEL,
  STATUS_MARK,
  toggleExcluded,
  type DocData,
  type SourceFilter,
} from "@/lib/awra/doc";
import { formatSourceTitle } from "@/lib/awra/export";
import type { GenerationTelemetry } from "@/lib/awra/schema";

const FILTERS: [SourceFilter, string][] = [
  ["all", "All"],
  ["official", "Official"],
  ["independent", "Independent"],
  ["news", "News"],
  ["reviews", "Reviews"],
  ["community", "Community"],
  ["documents", "Documents"],
  ["snippets", "Snippets"],
];

const TYPE_LABEL: Record<string, string> = {
  official_website: "Official website",
  official_documentation: "Official documentation",
  news_article: "News",
  independent_review: "Review",
  community_discussion: "Community",
  public_pdf: "Public document",
  other_public: "Other public source",
};

export function SourcesTab({
  d,
  activeN,
  setActiveN,
  commit,
  jumpClaim,
}: {
  d: DocData;
  activeN: number | null;
  setActiveN: (n: number | null) => void;
  commit: (n: DocData) => void;
  jumpClaim: (id: string) => void;
}) {
  const [f, setF] = useState<SourceFilter>("all");
  const [q, setQ] = useState("");
  const r = d.report;
  const list = filterSources(r.sources, f, q);

  return (
    <div>
      <div className="space-y-2.5 border-b p-3.5">
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search source title or domain…"
          aria-label="Search sources"
          className="h-10 w-full rounded-md border bg-aw-bg px-3 text-[15px] outline-none focus:border-aw-muted"
        />
        <div className="flex flex-wrap gap-1.5">
          {FILTERS.map(([id, l]) => (
            <button
              key={id}
              type="button"
              onClick={() => setF(id)}
              aria-pressed={f === id}
              className={`rounded-md px-2.5 py-1 text-[13px] transition-colors ${
                f === id ? "bg-aw-elevated font-medium text-aw-fg" : "text-aw-muted hover:text-aw-fg"
              }`}
            >
              {l}
            </button>
          ))}
        </div>
      </div>

      <ul className="divide-y">
        {list.length === 0 && <li className="p-4 text-[14px] text-aw-muted">No sources match your filter.</li>}
        {list.map((s) => {
          const open = activeN === s.n;
          const ex = d.excluded.includes(s.id);
          const href = safeHref(s.url);
          const cleanTitle = formatSourceTitle(s);
          const claims = r.claims.filter((c) => c.sourceIds.includes(s.id));
          return (
            <li key={s.id} id={`src-${s.n}`} className={open ? "bg-aw-elevated/60" : ""}>
              <button
                type="button"
                onClick={() => setActiveN(open ? null : s.n)}
                aria-expanded={open}
                className="flex w-full items-start gap-2.5 px-3.5 py-3 text-left hover:bg-aw-elevated"
              >
                <span className="mt-0.5 font-aw-mono text-[13px] font-semibold text-aw-accent">[{s.n}]</span>
                <span className="min-w-0 flex-1">
                  <span className={`block truncate text-[15px] font-medium ${ex ? "line-through opacity-50" : ""}`}>
                    {cleanTitle}
                  </span>
                  <span className="mt-0.5 block truncate font-aw-mono text-[12px] text-aw-muted">
                    {s.domain} · {TYPE_LABEL[s.type] ?? s.type}
                    {s.completeness === "search_snippet_only" ? " · snippet" : ""}
                    {!s.cited ? " · not cited" : ""}
                  </span>
                </span>
              </button>
              {open && (
                <div className="space-y-2.5 px-3.5 pb-4 pl-9 text-[13px]">
                  <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-aw-muted">
                    <dt>Type</dt>
                    <dd>{TYPE_LABEL[s.type] ?? s.type} ({s.statementClass.replace("_", " ")})</dd>
                    <dt>Published</dt>
                    <dd>{s.publishedDate ? formatReportDate(s.publishedDate) : "unknown"}</dd>
                    <dt>Accessed</dt>
                    <dd>{formatReportDate(s.accessDate)}</dd>
                    <dt>Content</dt>
                    <dd>{s.completeness.replace(/_/g, " ")} · {s.extractionMethod.replace(/_/g, " ")}</dd>
                    <dt>Evidence</dt>
                    <dd>{[...new Set(claims.map((c) => STATUS_LABEL[c.status]))].join(", ") || "not used by a claim"}</dd>
                  </dl>
                  {s.completeness === "search_snippet_only" && (
                    <p className="text-aw-muted">Search snippet only. This page was not read in full.</p>
                  )}
                  {s.excerpts.map((t, i) => (
                    <blockquote
                      key={i}
                      className="whitespace-pre-wrap border-l-2 border-aw-accent pl-2.5 font-aw-mono text-[12px] leading-relaxed text-aw-muted"
                    >
                      {t}
                    </blockquote>
                  ))}
                  <div className="flex flex-wrap items-center gap-4 pt-1">
                    {href && (
                      <a
                        href={href}
                        target="_blank"
                        rel="noopener noreferrer nofollow"
                        className="inline-flex items-center gap-1.5 font-medium text-aw-accent hover:underline"
                      >
                        <ExternalLink size={15} />
                        <span>Open original</span>
                      </a>
                    )}
                    <label className="inline-flex items-center gap-1.5 text-aw-muted">
                      <input
                        type="checkbox"
                        checked={ex}
                        onChange={() => commit(toggleExcluded(d, s.id))}
                        className="h-4 w-4 accent-aw-accent"
                      />
                      <span>Exclude source</span>
                    </label>
                  </div>
                  {ex && <p className="text-aw-accent">Excluded: claims relying only on this source are flagged as unsupported.</p>}
                  {claims.length > 0 && (
                    <div>
                      <p className="mb-1 text-aw-muted">Referenced by</p>
                      {claims.map((c) => (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => jumpClaim(c.id)}
                          className="block w-full truncate py-0.5 text-left hover:text-aw-accent"
                          title={c.text}
                        >
                          <span className="mr-1.5 opacity-60">{STATUS_MARK[c.userEdited ? "USER_EDITED" : c.status]}</span>
                          {c.text}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

const PURPOSE_LABEL: Record<string, string> = {
  availability_check: "Availability check",
  research_planning: "Research planning",
  evidence_analysis: "Evidence analysis",
  report_synthesis: "Report synthesis",
  section_continuation: "Section continuation",
  report_recovery: "Report recovery",
};

function formatDurationMs(ms: number): string {
  if (ms >= 60_000) {
    const mins = Math.floor(ms / 60_000);
    const secs = ((ms % 60_000) / 1000).toFixed(1);
    return `${mins}m ${secs}s`;
  }
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`;
}

function formatPrimaryModelSummary(t: GenerationTelemetry): string {
  if (t.contributingModels.length > 1) {
    return t.contributingModels
      .map((m) =>
        m.respondingModel && m.respondingModel !== m.requestedModel
          ? `${m.provider} · ${m.requestedModel} (${m.respondingModel})`
          : `${m.provider} · ${m.requestedModel}`,
      )
      .join("; ");
  }
  const single = t.contributingModels[0];
  if (single) {
    return single.respondingModel && single.respondingModel !== single.requestedModel
      ? `${single.provider} · ${single.requestedModel} (responded: ${single.respondingModel})`
      : `${single.provider} · ${single.requestedModel}`;
  }
  if (t.primaryProvider) {
    const resp =
      t.primaryRespondingModel && t.primaryRespondingModel !== t.primaryRequestedModel
        ? ` (responded: ${t.primaryRespondingModel})`
        : "";
    return `${t.primaryProvider}${t.primaryRequestedModel ? ` · ${t.primaryRequestedModel}` : ""}${resp}`;
  }
  return "None (evidence-only output)";
}

export function InfoTab({ d }: { d: DocData }) {
  const r = d.report;
  const evidenceOnly = isEvidenceOnlyReport(r);
  const lengthLabel = r.reportLength === "custom" && r.customLength
    ? `Custom (${r.customLength})`
    : r.reportLength
      ? r.reportLength[0].toUpperCase() + r.reportLength.slice(1)
      : "Standard";

  const rows: [string, string][] = [
    ["Mode", r.modeLabel],
    ["Depth", r.depth[0].toUpperCase() + r.depth.slice(1)],
    ["Report length", lengthLabel],
    [
      "Status",
      r.status === "partial"
        ? evidenceOnly
          ? `Evidence-only partial (${r.partialReason ?? "AI analysis pending"})`
          : `Partial: ${r.partialReason ?? "Incomplete"}`
        : "Complete",
    ],
    ["Created", formatReportDate(r.researchDate)],
    ["Websites", r.websites.join(", ")],
    ["Sections", `${r.sections.length - d.hidden.length} visible${d.hidden.length ? ` (${d.hidden.length} hidden)` : ""}`],
    ["Sources", `${r.sources.length} (${d.excluded.length} excluded)`],
    ["Claims", String(r.claims.length)],
    ["Conflicts", String(r.conflicts.length)],
    ["Pages", `${r.usage.pagesRetrieved} retrieved / ${r.usage.used.page ?? 0} attempted`],
    ["Searches", `${r.usage.used.search ?? 0}/${r.usage.limits.search ?? 0}`],
    ["AI attempts", `${r.usage.used.ai ?? 0}/${r.usage.limits.ai ?? 0}`],
    [
      "Tokens",
      r.generationTelemetry
        ? typeof r.generationTelemetry.actualTotalTokens === "number"
          ? `${r.generationTelemetry.actualTotalTokens.toLocaleString()} actual (≈${r.generationTelemetry.estimatedInputTokens.toLocaleString()} est. input)`
          : `Not reported (≈${r.generationTelemetry.estimatedInputTokens.toLocaleString()} est. input)`
        : r.usage.reportedTokens
          ? String(r.usage.reportedTokens)
          : `Not reported (≈${r.usage.estInputTokens} est. input)`,
    ],
  ];

  const telemetry = r.generationTelemetry;

  return (
    <div className="space-y-5 p-4 text-[14px]">
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2">
        {rows.map(([k, v]) => (
          <Fragment key={k}>
            <dt className="text-aw-muted">{k}</dt>
            <dd className="break-words text-aw-fg">{v}</dd>
          </Fragment>
        ))}
      </dl>

      <details className="rounded-lg border bg-aw-bg/55 p-3">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-[12px] font-medium uppercase tracking-wider text-aw-muted">
          <span>Generation details</span>
          <span className="inline-flex items-center gap-1.5 font-aw-mono text-[11px] normal-case tracking-normal text-aw-fg">
            {telemetry
              ? telemetry.primaryRequestedModel || telemetry.primaryProvider || "Evidence only"
              : "Unavailable"}
            <ChevronDown size={14} className="text-aw-muted" />
          </span>
        </summary>
        {!telemetry ? (
          <p className="mt-2.5 border-t pt-2.5 text-[12.5px] text-aw-muted">
            Generation details unavailable.
          </p>
        ) : (
          <div className="mt-2.5 space-y-3 border-t pt-2.5 text-[12.5px]">
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5">
              <dt className="text-aw-muted">Report generated by</dt>
              <dd className="break-words font-aw-mono text-[12px] text-aw-fg">
                {formatPrimaryModelSummary(telemetry)}
              </dd>
              <dt className="text-aw-muted">Search provider</dt>
              <dd className="text-aw-fg">
                {telemetry.researchProviders.searchProvidersUsed.length
                  ? `${telemetry.researchProviders.searchProvidersUsed.join(", ")} (${telemetry.researchProviders.searchAttempts} live${telemetry.researchProviders.cachedSearchReuses ? `, ${telemetry.researchProviders.cachedSearchReuses} cached` : ""})`
                  : "None"}
              </dd>
              <dt className="text-aw-muted">Website extraction</dt>
              <dd className="text-aw-fg">
                {telemetry.researchProviders.extractionProvidersUsed.length
                  ? telemetry.researchProviders.extractionProvidersUsed.join(", ")
                  : "None"}
              </dd>
              <dt className="text-aw-muted">Sources collected</dt>
              <dd className="text-aw-fg">
                {r.sources.length}
                {telemetry.researchProviders.snippetOnlyEvidence > 0
                  ? ` (${telemetry.researchProviders.snippetOnlyEvidence} snippet-only)`
                  : ""}
              </dd>
              <dt className="text-aw-muted">Full pages read</dt>
              <dd className="text-aw-fg">
                {telemetry.researchProviders.successfulPageReads}
                {telemetry.researchProviders.failedPageReads > 0
                  ? ` (${telemetry.researchProviders.failedPageReads} failed)`
                  : ""}
                {telemetry.researchProviders.externalExtractionFallbacks > 0
                  ? ` · ${telemetry.researchProviders.externalExtractionFallbacks} fallback`
                  : ""}
              </dd>
              <dt className="text-aw-muted">AI requests</dt>
              <dd className="text-aw-fg">
                {telemetry.totalAiRequests} ({telemetry.successfulAiRequests} succeeded, {telemetry.failedAiRequests} failed
                {telemetry.recoveryAttempts > 0 ? `, ${telemetry.recoveryAttempts} recovery` : ""})
              </dd>
              <dt className="text-aw-muted">Reported tokens</dt>
              <dd className="font-aw-mono text-[11.5px] text-aw-fg">
                {typeof telemetry.actualTotalTokens === "number"
                  ? `${telemetry.actualTotalTokens.toLocaleString()}${
                      typeof telemetry.actualInputTokens === "number" && typeof telemetry.actualOutputTokens === "number"
                        ? ` (${telemetry.actualInputTokens.toLocaleString()} in / ${telemetry.actualOutputTokens.toLocaleString()} out)`
                        : ""
                    }`
                  : "Not reported by provider"}
              </dd>
              <dt className="text-aw-muted">Estimated input</dt>
              <dd className="font-aw-mono text-[11.5px] text-aw-muted">
                ~{telemetry.estimatedInputTokens.toLocaleString()} tokens (heuristic)
              </dd>
              <dt className="text-aw-muted">Generation time</dt>
              <dd className="font-aw-mono text-[11.5px] text-aw-fg">
                {formatDurationMs(telemetry.totalDurationMs)}
              </dd>
              <dt className="text-aw-muted">Generated at</dt>
              <dd className="font-aw-mono text-[11.5px] text-aw-muted">
                {formatReportDate(telemetry.generatedAt)} {telemetry.generatedAt.slice(11, 19)} UTC
              </dd>
            </dl>

            {Object.keys(telemetry.requestsByPurpose).length > 0 && (
              <div className="space-y-1">
                <p className="text-[11px] font-medium uppercase tracking-wider text-aw-muted">Requests by purpose</p>
                <p className="font-aw-mono text-[11px] text-aw-muted">
                  {Object.entries(telemetry.requestsByPurpose)
                    .map(([k, v]) => `${PURPOSE_LABEL[k] ?? k}: ${v}`)
                    .join(" · ")}
                </p>
              </div>
            )}

            {telemetry.executionOrder.length > 0 && (
              <div className="space-y-1">
                <p className="text-[11px] font-medium uppercase tracking-wider text-aw-muted">Execution order</p>
                <p className="break-words font-aw-mono text-[11px] text-aw-muted">
                  {telemetry.executionOrder.join(" → ")}
                </p>
              </div>
            )}

            {telemetry.attempts.length > 0 && (
              <div className="space-y-1.5">
                <p className="text-[11px] font-medium uppercase tracking-wider text-aw-muted">
                  AI attempt log ({telemetry.attempts.length})
                </p>
                <ul className="max-h-44 space-y-1 overflow-y-auto pr-1 font-aw-mono text-[11px]">
                  {telemetry.attempts.map((a, idx) => (
                    <li key={idx} className="rounded border bg-aw-surface/65 px-2 py-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-aw-fg">
                          {idx + 1}. {a.provider}
                          {a.model ? `/${a.model}` : ""}
                        </span>
                        <span className={a.ok ? "text-emerald-500" : "text-aw-accent"}>
                          {a.ok ? "OK" : a.code || "FAILED"}
                        </span>
                      </div>
                      <p className="mt-0.5 text-[10.5px] text-aw-muted">
                        {PURPOSE_LABEL[a.purpose ?? "report_synthesis"] ?? a.purpose}
                        {a.respondingModel && a.respondingModel !== a.model ? ` · resp: ${a.respondingModel}` : ""}
                        {typeof a.latencyMs === "number" ? ` · ${a.latencyMs}ms` : ""}
                        {typeof a.totalTokens === "number" ? ` · ${a.totalTokens} tok` : ""}
                        {!a.ok && a.status ? ` · HTTP ${a.status}` : ""}
                      </p>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </details>

      {r.sourceStats && (
        <div className="rounded-lg border bg-aw-bg/55 p-3">
          <p className="text-[12px] font-medium uppercase tracking-wider text-aw-muted">Source Relevance Filtering</p>
          <p className="mt-1 font-aw-mono text-[12px] text-aw-fg">
            {r.sourceStats.relevant} relevant of {r.sourceStats.collected} collected ({r.sourceStats.rejected} off-topic filtered)
          </p>
          {r.coverageStatus === "limited" && (
            <p className="mt-1 text-[12px] text-aw-accent">
              Limited coverage: retrieved public evidence supported only a brief report.
            </p>
          )}
        </div>
      )}

      {r.urlCoverage && r.urlCoverage.length > 0 && (
        <div className="rounded-lg border bg-aw-bg/55 p-3">
          <p className="text-[12px] font-medium uppercase tracking-wider text-aw-muted">
            Per-URL Coverage{r.urlRelationship ? ` (${r.urlRelationship.replace("_", " + ")})` : ""}
          </p>
          <ul className="mt-2 space-y-2 text-[12px]">
            {r.urlCoverage.map((cov) => (
              <li key={cov.url} className="rounded border bg-aw-surface/65 p-2">
                <p className="font-medium text-aw-fg">
                  {cov.entityName}{" "}
                  <span className="font-aw-mono text-[11px] font-normal uppercase text-aw-muted">· {cov.role}</span>
                </p>
                <p className="truncate font-aw-mono text-[11px] text-aw-muted" title={cov.url}>
                  {cov.url}
                </p>
                <p className="mt-0.5 font-aw-mono text-[11px] text-aw-muted">
                  Pages: {cov.pagesRetrieved}/{cov.pagesAttempted} · Relevant sources: {cov.relevantSources}
                </p>
                {cov.accessLimitations.length > 0 && (
                  <p className="mt-0.5 text-[11px] text-aw-accent">{cov.accessLimitations[0]}</p>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {r.question && (
        <div className="rounded-lg border bg-aw-bg/55 p-3">
          <p className="text-[12px] font-medium uppercase tracking-wider text-aw-muted">Research Instructions</p>
          <p className="mt-1 leading-relaxed text-aw-fg">{r.question}</p>
        </div>
      )}

      {r.plan && r.plan.topics.length > 0 && (
        <div className="rounded-lg border bg-aw-bg/55 p-3">
          <p className="text-[12px] font-medium uppercase tracking-wider text-aw-muted">
            Saved Research Plan ({r.plan.topics.length} objectives)
          </p>
          <ul className="mt-2 max-h-56 space-y-1 overflow-y-auto pr-1 text-[13px] text-aw-muted">
            {r.plan.topics.map((t, i) => (
              <li key={i} className="leading-snug">
                • {t}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
