"use client";
import { Check, Copy, ExternalLink, FilePlus2, Loader2, SendHorizontal } from "lucide-react";
import Link from "next/link";
import { Fragment, useRef, useState } from "react";
import { citesOf, filterSources, retrieve, safeHref, STATUS_LABEL, STATUS_MARK, toggleExcluded, type DocData, type SourceFilter } from "@/lib/awra/doc";
import type { Block } from "@/lib/awra/schema";

export type Seg = { text: string; claimIds: string[]; kind: "fact" | "inference" | "gap" };
export type ChatMsg = { role: "user"; text: string } | { role: "assistant"; question: string; segments: Seg[]; needsResearch: boolean; suggestion: string };
const FILTERS: [SourceFilter, string][] = [["all", "All"], ["official", "Official"], ["independent", "Independent"], ["news", "News"], ["reviews", "Reviews"], ["community", "Community"], ["documents", "Documents"], ["snippets", "Snippets"]];
const TYPE_LABEL: Record<string, string> = { official_website: "Official website", official_documentation: "Official documentation", news_article: "News", independent_review: "Review", community_discussion: "Community", public_pdf: "Public document", other_public: "Other public source" };

export function segmentsToBlocks(segs: Seg[]): Block[] {
  return segs.map((s): Block => s.kind === "gap" ? { type: "callout", tone: "note", text: s.text, claimIds: [], cites: [] }
    : { type: "paragraph", text: s.kind === "inference" ? `Interpretation: ${s.text}` : s.text, claimIds: s.claimIds, cites: [] });
}

export function SourcesTab({ d, activeN, setActiveN, commit, jumpClaim }: { d: DocData; activeN: number | null; setActiveN: (n: number | null) => void; commit: (n: DocData) => void; jumpClaim: (id: string) => void }) {
  const [f, setF] = useState<SourceFilter>("all"); const [q, setQ] = useState("");
  const r = d.report; const list = filterSources(r.sources, f, q);
  return (
    <div>
      <div className="space-y-2 border-b p-2">
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search title or domain" aria-label="Search sources" className="h-7 w-full rounded border bg-aw-bg px-2 text-xs outline-none focus:border-aw-muted" />
        <div className="flex flex-wrap gap-1">{FILTERS.map(([id, l]) => <button key={id} onClick={() => setF(id)} aria-pressed={f === id} className={`rounded px-1.5 py-0.5 text-[10px] ${f === id ? "bg-aw-elevated text-aw-fg" : "text-aw-muted hover:text-aw-fg"}`}>{l}</button>)}</div>
      </div>
      <ul className="divide-y">
        {list.length === 0 && <li className="p-3 text-xs text-aw-muted">No sources match.</li>}
        {list.map((s) => {
          const open = activeN === s.n; const ex = d.excluded.includes(s.id); const href = safeHref(s.url);
          const claims = r.claims.filter((c) => c.sourceIds.includes(s.id));
          return (
            <li key={s.id} id={`src-${s.n}`} className={open ? "bg-aw-elevated/60" : ""}>
              <button onClick={() => setActiveN(open ? null : s.n)} aria-expanded={open} className="flex w-full items-start gap-2 px-3 py-2 text-left hover:bg-aw-elevated">
                <span className="mt-0.5 font-aw-mono text-[10px] text-aw-accent">[{s.n}]</span>
                <span className="min-w-0 flex-1">
                  <span className={`block truncate text-xs ${ex ? "line-through opacity-50" : ""}`}>{s.title}</span>
                  <span className="block truncate font-aw-mono text-[10px] text-aw-muted">{s.domain} · {TYPE_LABEL[s.type] ?? s.type}{s.completeness === "search_snippet_only" ? " · snippet" : ""}{!s.cited ? " · not cited" : ""}</span>
                </span>
              </button>
              {open && (
                <div className="space-y-2 px-3 pb-3 pl-8 text-[11px]">
                  <dl className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 text-aw-muted">
                    <dt>Type</dt><dd>{TYPE_LABEL[s.type] ?? s.type} ({s.statementClass.replace("_", " ")})</dd>
                    <dt>Published</dt><dd>{s.publishedDate?.slice(0, 10) ?? "unknown"}</dd><dt>Accessed</dt><dd>{s.accessDate.slice(0, 10)}</dd>
                    <dt>Content</dt><dd>{s.completeness.replace(/_/g, " ")} · {s.extractionMethod.replace(/_/g, " ")}</dd>
                    <dt>Evidence</dt><dd>{[...new Set(claims.map((c) => STATUS_LABEL[c.status]))].join(", ") || "not used by a claim"}</dd>
                  </dl>
                  {s.completeness === "search_snippet_only" && <p className="text-aw-muted">Search snippet only. This page was not read in full.</p>}
                  {s.excerpts.map((t, i) => <blockquote key={i} className="whitespace-pre-wrap border-l-2 border-aw-accent pl-2 font-aw-mono leading-relaxed text-aw-muted">{t}</blockquote>)}
                  <div className="flex flex-wrap items-center gap-3">
                    {href && <a href={href} target="_blank" rel="noopener noreferrer nofollow" className="flex items-center gap-1 text-aw-accent hover:underline"><ExternalLink size={11} />Open original</a>}
                    <label className="flex items-center gap-1 text-aw-muted"><input type="checkbox" checked={ex} onChange={() => commit(toggleExcluded(d, s.id))} className="accent-[#f54e00]" />Exclude source</label>
                  </div>
                  {ex && <p className="text-aw-accent">Excluded: claims relying only on this source are flagged as unsupported.</p>}
                  {claims.length > 0 && <div><p className="mb-0.5 text-aw-muted">Referenced by</p>{claims.map((c) => <button key={c.id} onClick={() => jumpClaim(c.id)} className="block w-full truncate text-left hover:text-aw-accent" title={c.text}><span className="mr-1 opacity-60">{STATUS_MARK[c.userEdited ? "USER_EDITED" : c.status]}</span>{c.text}</button>)}</div>}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function ChatTab({ d, mock, msgs, setMsgs, activeN, onCite, insert, researchHref }: { d: DocData; mock: boolean; msgs: ChatMsg[]; setMsgs: React.Dispatch<React.SetStateAction<ChatMsg[]>>; activeN: number | null; onCite: (n: number) => void; insert: (heading: string, segs: Seg[]) => void; researchHref: (s: string) => string }) {
  const [draft, setDraft] = useState(""); const [busy, setBusy] = useState(false); const [err, setErr] = useState(""); const [copied, setCopied] = useState(-1);
  const ctl = useRef<AbortController | null>(null); const lock = useRef(false);
  async function send() {
    const q = draft.trim();
    if (!q || lock.current) return;
    if (mock) {
      setErr("");
      setDraft("");
      const ctx = retrieve(d, q);
      const qWords = new Set(q.toLowerCase().match(/[a-z0-9$]{3,}/g) ?? []);
      const matched = ctx.claims.filter((c) => (c.text.toLowerCase().match(/[a-z0-9$]{3,}/g) ?? []).some((w) => qWords.has(w))).slice(0, 3);
      const segments: Seg[] = matched.length
        ? matched.map((c) => ({ text: c.text, claimIds: [c.id], kind: c.status === "INFERENCE" ? "inference" : "fact" }))
        : [{ text: "No directly matching claims were found in the local mock report for this question (deterministic local mock reply; 0 API calls).", claimIds: [], kind: "gap" }];
      setMsgs((m) => [
        ...m,
        { role: "user", text: q },
        { role: "assistant", question: q, segments, needsResearch: matched.length === 0, suggestion: matched.length === 0 ? q : "" },
      ]);
      return;
    }
    lock.current = true; setBusy(true); setErr(""); setDraft(""); const hist = msgs.slice(-4).map((m) => ({ role: m.role, text: (m.role === "user" ? m.text : m.segments.map((s) => s.text).join(" ")).slice(0, 800) }));
    setMsgs((m) => [...m, { role: "user", text: q }]);
    const c = new AbortController(); ctl.current = c;
    try {
      const res = await fetch("/api/awra/chat", { method: "POST", signal: c.signal, headers: { "content-type": "application/json" }, body: JSON.stringify({ question: q, history: hist, context: retrieve(d, q) }) });
      const j = await res.json(); if (!res.ok) throw new Error(j?.error?.message ?? "Request failed");
      setMsgs((m) => [...m, { role: "assistant", question: q, segments: j.segments, needsResearch: !!j.needsResearch, suggestion: j.researchSuggestion ?? "" }]);
    } catch (e) { setErr(c.signal.aborted ? "Cancelled." : e instanceof Error ? e.message : "Failed"); }
    finally { lock.current = false; setBusy(false); }
  }
  return (
    <div className="flex h-full flex-col">
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3 text-xs">
        {msgs.length === 0 && <p className="text-aw-muted">{mock ? "Mock chat mode: matches local report evidence deterministically (0 API calls). Citations and Insert into report work normally." : "Ask about this report. Answers use only the report and its collected evidence; one AI request per question. No new web research is run."}</p>}
        {msgs.map((m, i) => m.role === "user" ? <div key={i} className="ml-6 rounded bg-aw-elevated px-2.5 py-1.5">{m.text}</div> : (
          <div key={i} className="space-y-1.5 leading-relaxed text-aw-fg/90">
            {m.segments.map((s, k) => (
              <p key={k} className={s.kind === "gap" ? "text-aw-muted" : ""}>
                {s.kind === "inference" && <span className="mr-1 text-[10px] text-aw-muted">Interpretation:</span>}{s.kind === "gap" && <span className="mr-1 text-[10px]">Not in report evidence:</span>}{s.text}
                {citesOf(d.report, s.claimIds).map((n) => <button key={n} onClick={() => onCite(n)} className={`mx-0.5 font-aw-mono text-[10px] text-aw-accent hover:underline ${activeN === n ? "underline" : ""}`}>[{n}]</button>)}
              </p>
            ))}
            {m.needsResearch && <p className="rounded border p-2 text-aw-muted">The report may not contain enough evidence. {m.suggestion && <>Suggested: “{m.suggestion}”. </>}<Link href={researchHref(m.suggestion || m.question)} className="text-aw-accent hover:underline">Plan additional research</Link> (separate action; nothing runs until you start it).</p>}
            <div className="flex gap-3 text-[10px] text-aw-muted">
              <button onClick={() => { navigator.clipboard?.writeText(m.segments.map((s) => s.text).join("\n")); setCopied(i); setTimeout(() => setCopied(-1), 1200); }} className="flex items-center gap-1 hover:text-aw-fg">{copied === i ? <Check size={11} /> : <Copy size={11} />}Copy</button>
              <button onClick={() => insert(m.question.slice(0, 80), m.segments)} className="flex items-center gap-1 hover:text-aw-fg"><FilePlus2 size={11} />Insert into report</button>
            </div>
          </div>
        ))}
        {busy && <p className="flex items-center gap-2 text-aw-muted"><Loader2 size={12} className="animate-spin" />Thinking… <button onClick={() => ctl.current?.abort()} className="underline">Cancel</button></p>}
        {err && <p role="alert" className="text-aw-accent">{err}</p>}
      </div>
      <form onSubmit={(e) => { e.preventDefault(); void send(); }} className="flex shrink-0 items-center gap-1 border-t p-2">
        <input value={draft} onChange={(e) => setDraft(e.target.value)} maxLength={500} placeholder={mock ? "Ask about mock report (local, 0 API)" : "Ask about this report"} aria-label="Ask about this report"
          className="h-7 min-w-0 flex-1 rounded border bg-aw-bg px-2 text-xs outline-none placeholder:text-aw-muted/60 focus:border-aw-muted" />
        <button type="submit" disabled={busy || !draft.trim()} aria-label="Send" className="flex h-7 w-7 items-center justify-center rounded bg-aw-accent text-white hover:brightness-110 disabled:opacity-40"><SendHorizontal size={13} /></button>
      </form>
    </div>
  );
}

export function InfoTab({ d }: { d: DocData }) {
  const r = d.report;
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 p-3 text-xs">
      {([["Mode", r.modeLabel], ["Depth", r.depth], ["Status", r.status === "partial" ? `Partial: ${r.partialReason}` : "Complete"], ["Date", r.researchDate.slice(0, 10)], ["Websites", r.websites.join(", ")], ["Sources", `${r.sources.length} (${d.excluded.length} excluded)`],
        ["Claims", String(r.claims.length)], ["Conflicts", String(r.conflicts.length)], ["Pages", `${r.usage.pagesRetrieved} retrieved / ${r.usage.used.page ?? 0} attempted`], ["Searches", `${r.usage.used.search ?? 0}/${r.usage.limits.search ?? 0}`],
        ["AI attempts", `${r.usage.used.ai ?? 0}/${r.usage.limits.ai ?? 0}`], ["Tokens", r.usage.reportedTokens ? String(r.usage.reportedTokens) : `not reported (≈${r.usage.estInputTokens} est. input)`]] as [string, string][]).map(([k, v]) => <Fragment key={k}><dt className="text-aw-muted">{k}</dt><dd className="break-words">{v}</dd></Fragment>)}
    </dl>
  );
}
