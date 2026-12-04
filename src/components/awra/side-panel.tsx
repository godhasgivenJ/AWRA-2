"use client";
import { ExternalLink } from "lucide-react";
import { Fragment, useState } from "react";
import {
  filterSources,
  isEvidenceOnlyReport,
  safeHref,
  STATUS_LABEL,
  STATUS_MARK,
  toggleExcluded,
  type DocData,
  type SourceFilter,
} from "@/lib/awra/doc";
import { formatSourceTitle } from "@/lib/awra/export";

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
                    <dd>{s.publishedDate?.slice(0, 10) ?? "unknown"}</dd>
                    <dt>Accessed</dt>
                    <dd>{s.accessDate.slice(0, 10)}</dd>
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
    ["Created", r.researchDate.slice(0, 10)],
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
      r.usage.reportedTokens
        ? String(r.usage.reportedTokens)
        : `not reported (≈${r.usage.estInputTokens} est. input)`,
    ],
  ];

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
