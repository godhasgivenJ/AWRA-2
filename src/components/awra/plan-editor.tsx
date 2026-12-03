"use client";
import { useState } from "react";
import { Plus, X } from "lucide-react";
import { buildPlan, questionsFor } from "@/lib/awra/modes";
import type { Plan, RequestInput } from "@/lib/awra/schema";

function List({ label, items, onChange, hint }: { label: string; items: string[]; onChange: (v: string[]) => void; hint?: string }) {
  const [draft, setDraft] = useState("");
  return (
    <div>
      <p className="mb-1 text-xs text-aw-muted">{label} {hint && <span className="opacity-70">· {hint}</span>}</p>
      <ul className="space-y-1">
        {items.map((t, i) => (
          <li key={i} className="flex items-center gap-1">
            <input value={t} onChange={(e) => onChange(items.map((x, j) => (j === i ? e.target.value : x)))} aria-label={`${label} ${i + 1}`}
              className="h-7 min-w-0 flex-1 rounded border bg-aw-bg px-2 text-xs outline-none focus:border-aw-muted" />
            <button onClick={() => onChange(items.filter((_, j) => j !== i))} aria-label="Remove" className="flex h-7 w-7 items-center justify-center rounded text-aw-muted hover:bg-aw-elevated"><X size={12} /></button>
          </li>
        ))}
      </ul>
      <form onSubmit={(e) => { e.preventDefault(); if (draft.trim()) { onChange([...items, draft.trim()]); setDraft(""); } }} className="mt-1 flex gap-1">
        <input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Add…" aria-label={`Add to ${label}`} className="h-7 min-w-0 flex-1 rounded border bg-aw-bg px-2 text-xs outline-none placeholder:text-aw-muted/60 focus:border-aw-muted" />
        <button type="submit" aria-label="Add" className="flex h-7 w-7 items-center justify-center rounded border text-aw-muted hover:bg-aw-elevated"><Plus size={12} /></button>
      </form>
    </div>
  );
}

export function PlanEditor({ base, plan, setPlan, mock, onStart }: { base: RequestInput; plan: Plan; setPlan: (p: Plan) => void; mock: boolean; onStart: (answers: Record<string, string>) => void }) {
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [qOpen, setQOpen] = useState(false);
  const b = plan.budget;
  return (
    <div className="mt-8 space-y-5">
      {mock ? <p className="rounded border border-aw-accent/50 p-2 text-xs">Development mock mode: sample data only. No external requests are made.</p>
        : <p className="rounded border p-2 text-xs text-aw-muted">Live research. Starting makes real provider requests within the budget below.</p>}
      <div>
        <p className="mb-1 text-xs text-aw-muted">Research objective · {plan.modeLabel}</p>
        <input value={plan.objective} onChange={(e) => setPlan({ ...plan, objective: e.target.value })} className="h-8 w-full rounded border bg-aw-bg px-2 text-sm outline-none focus:border-aw-muted" />
      </div>
      <List label="Topics to investigate" items={plan.topics} onChange={(topics) => setPlan({ ...plan, topics })} />
      <List label="External search queries" items={plan.searchQueries} onChange={(searchQueries) => setPlan({ ...plan, searchQueries: searchQueries.slice(0, b.searches) })} hint={plan.options.external ? `max ${b.searches}` : "external search off"} />
      <List label="Expected report sections" items={plan.sections} onChange={(sections) => setPlan({ ...plan, sections })} />
      <p className="text-xs text-aw-muted">Priority pages: {plan.priorityCategories.join(", ")}. Budget: {b.pages} pages, {b.searches} searches, {b.aiAttempts} AI attempts{plan.options.pdf ? `, up to ${b.pdfs} PDFs` : ""}.</p>
      <div className="rounded border">
        <button onClick={() => setQOpen((v) => !v)} aria-expanded={qOpen} className="flex w-full items-center justify-between px-3 py-2 text-left text-xs hover:bg-aw-surface">
          <span>Optional questions</span><span className="text-aw-muted">{qOpen ? "Hide (skip)" : "Show"}</span>
        </button>
        {qOpen && (
          <div className="space-y-2 border-t p-3 text-xs">
            {questionsFor(plan.mode).map((q) => (
              <label key={q.id} className="block"><span className="text-aw-muted">{q.label}</span>
                {q.kind === "choice" ? (
                  <select value={answers[q.id] ?? ""} onChange={(e) => setAnswers({ ...answers, [q.id]: e.target.value })} className="mt-1 h-7 w-full rounded border bg-aw-bg px-2"><option value="">—</option>{q.options!.map((o) => <option key={o}>{o}</option>)}</select>
                ) : (
                  <input value={answers[q.id] ?? ""} onChange={(e) => setAnswers({ ...answers, [q.id]: e.target.value })} maxLength={500} className="mt-1 h-7 w-full rounded border bg-aw-bg px-2 outline-none focus:border-aw-muted" />
                )}
              </label>
            ))}
            <button onClick={() => setPlan(buildPlan({ ...base, answers }))} className="rounded border px-2 py-1 hover:bg-aw-elevated">Rebuild plan from answers</button>
          </div>
        )}
      </div>
      <button onClick={() => onStart(answers)} className="h-8 rounded bg-aw-accent px-4 text-xs font-medium text-white hover:brightness-110">{mock ? "Run mock preview" : "Start research"}</button>
    </div>
  );
}
