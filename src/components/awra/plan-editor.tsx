"use client";
import { useEffect, useState } from "react";
import { ArrowRight, ChevronDown, ChevronRight, Layers, ListChecks, Plus, RefreshCw, Search, SlidersHorizontal, Sparkles, UserCheck, X } from "lucide-react";
import { loadResearchDraft, saveResearchDraft } from "@/lib/awra/draft";
import { buildPlan, questionsFor } from "@/lib/awra/modes";
import type { ModeId, Plan, RequestInput } from "@/lib/awra/schema";
import { Reveal } from "./reveal";

function PlanGroup({
  icon,
  title,
  subtitle,
  items,
  onChange,
  numbered = false,
  maxItems = 30,
  defaultOpen = true,
}: {
  icon: React.ReactNode;
  title: string;
  subtitle?: string;
  items: string[];
  onChange: (v: string[]) => void;
  numbered?: boolean;
  maxItems?: number;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const [expandedIdx, setExpandedIdx] = useState<number | null>(null);
  const [draft, setDraft] = useState("");

  function addItem() {
    const clean = draft.trim();
    if (!clean || items.length >= maxItems) return;
    onChange([...items, clean]);
    setDraft("");
    setOpen(true);
  }

  return (
    <section className="rounded-xl border bg-aw-surface/90 backdrop-blur-md">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-3 px-5 py-4 text-left transition-colors hover:bg-aw-elevated/50"
      >
        <div className="flex items-center gap-3">
          <span className="text-aw-accent">{icon}</span>
          <div>
            <h2 className="text-[20px] font-medium tracking-[-0.02em] text-aw-fg">{title}</h2>
            {subtitle && <p className="text-[13px] text-aw-muted">{subtitle}</p>}
          </div>
        </div>
        <div className="flex items-center gap-2.5">
          <span className="rounded-md border bg-aw-bg px-2.5 py-0.5 font-aw-mono text-[13px] text-aw-muted">
            {items.length}
          </span>
          {open ? <ChevronDown size={20} className="text-aw-muted" /> : <ChevronRight size={20} className="text-aw-muted" />}
        </div>
      </button>

      {open && (
        <div className="border-t px-5 py-4">
          {items.length === 0 ? (
            <p className="py-2 text-[15px] text-aw-muted">No items configured. Add an item below.</p>
          ) : (
            <ul className="max-h-[420px] space-y-2 overflow-y-auto pr-1">
              {items.map((t, i) => {
                const isExpanded = expandedIdx === i;
                return (
                  <li
                    key={i}
                    className="rounded-lg border bg-aw-bg/75 p-2.5 transition-colors focus-within:border-aw-muted"
                  >
                    <div className="flex items-start gap-2.5">
                      <button
                        type="button"
                        onClick={() => setExpandedIdx(isExpanded ? null : i)}
                        aria-label={isExpanded ? `Collapse ${title} ${i + 1}` : `Expand ${title} ${i + 1}`}
                        title={isExpanded ? "Collapse objective" : "Expand objective for multi-line editing"}
                        className="mt-1.5 flex h-6 w-6 shrink-0 items-center justify-center rounded text-aw-muted hover:bg-aw-elevated hover:text-aw-fg"
                      >
                        {numbered ? (
                          <span className="font-aw-mono text-[13px]">{i + 1}.</span>
                        ) : isExpanded ? (
                          <ChevronDown size={15} />
                        ) : (
                          <ChevronRight size={15} />
                        )}
                      </button>

                      {isExpanded ? (
                        <textarea
                          value={t}
                          rows={3}
                          aria-label={`${title} ${i + 1}`}
                          onChange={(e) => onChange(items.map((x, j) => (j === i ? e.target.value : x)))}
                          className="min-w-0 flex-1 resize-y bg-transparent py-1 text-[16px] leading-relaxed text-aw-fg outline-none"
                        />
                      ) : (
                        <input
                          value={t}
                          aria-label={`${title} ${i + 1}`}
                          onChange={(e) => onChange(items.map((x, j) => (j === i ? e.target.value : x)))}
                          className="h-9 min-w-0 flex-1 bg-transparent text-[16px] text-aw-fg outline-none"
                        />
                      )}

                      <button
                        type="button"
                        onClick={() => onChange(items.filter((_, j) => j !== i))}
                        aria-label={`Remove ${title} ${i + 1}`}
                        className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-aw-muted transition-colors hover:bg-aw-elevated hover:text-aw-accent"
                      >
                        <X size={17} />
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          {items.length < maxItems && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                addItem();
              }}
              className="mt-3 flex gap-2"
            >
              <input
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                placeholder={`Add to ${title.toLowerCase()}…`}
                aria-label={`Add to ${title}`}
                className="h-10 min-w-0 flex-1 rounded-md border bg-aw-bg px-3.5 text-[16px] text-aw-fg outline-none placeholder:text-aw-muted/60 focus:border-aw-muted"
              />
              <button
                type="submit"
                aria-label={`Add ${title}`}
                className="inline-flex h-10 items-center gap-1.5 rounded-md border bg-aw-bg px-3.5 text-[15px] font-medium text-aw-fg transition-colors hover:border-aw-muted hover:bg-aw-elevated"
              >
                <Plus size={18} />
                <span>Add</span>
              </button>
            </form>
          )}
        </div>
      )}
    </section>
  );
}

export function PlanEditor({
  base,
  plan,
  setPlan,
  mock,
  onStart,
  onSwitchMode,
}: {
  base: RequestInput;
  plan: Plan;
  setPlan: (p: Plan) => void;
  mock: boolean;
  onStart: (answers: Record<string, string>) => void;
  onSwitchMode?: (modeId: ModeId) => void;
}) {
  const [answers, setAnswers] = useState<Record<string, string>>(() => {
    if (mock) return {};
    const draft = loadResearchDraft();
    return draft?.url === base.url ? draft.answers : {};
  });
  const [qOpen, setQOpen] = useState(false);
  const b = plan.budget;
  const hasPlatformTarget = Boolean(plan.targetEntities?.some((t) => t.isPlatformHosted || t.ambiguous));

  // Persist edited plan fields & questionnaire answers back to the local research draft (debounced)
  useEffect(() => {
    if (mock) return;
    const timer = setTimeout(() => {
      saveResearchDraft({
        answers,
        audience: answers.audience ?? "",
        targetSubject: plan.targetSubject,
        editedObjective: plan.objective,
        editedTopics: plan.topics,
        editedSections: plan.sections,
        editedSearchQueries: plan.searchQueries,
      });
    }, 260);
    return () => clearTimeout(timer);
  }, [mock, answers, plan.targetSubject, plan.objective, plan.topics, plan.sections, plan.searchQueries]);

  return (
    <div className="mt-8 space-y-5">
      <Reveal>
        <div
          className={`rounded-xl border px-5 py-3.5 text-[15px] backdrop-blur-md ${
            mock ? "border-aw-accent/55 bg-aw-surface/90 text-aw-fg" : "bg-aw-surface/88 text-aw-muted"
          }`}
        >
          {mock
            ? "Development mock mode: uses deterministic sample data only. Zero external API requests will be made."
            : `Live research mode: executes within strict per-report caps (${b.pages} pages, ${b.searches} searches, ${b.aiAttempts} AI attempts${plan.options.pdf ? `, up to ${b.pdfs} PDFs` : ""}).`}
        </div>
      </Reveal>

      {plan.suggestedMode && onSwitchMode && (
        <Reveal>
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-aw-accent/45 bg-aw-surface/92 px-5 py-3.5 text-[14px] backdrop-blur-md">
            <p className="flex items-center gap-2.5 text-aw-fg">
              <Sparkles size={17} className="shrink-0 text-aw-accent" />
              <span>{plan.suggestedMode.reason}</span>
            </p>
            <button
              type="button"
              onClick={() => onSwitchMode(plan.suggestedMode!.id)}
              className="h-9 shrink-0 rounded-md border border-aw-accent/60 bg-aw-bg px-3.5 text-[14px] font-medium text-aw-fg hover:bg-aw-elevated"
            >
              Switch to {plan.suggestedMode.label}
            </button>
          </div>
        </Reveal>
      )}

      {hasPlatformTarget && (
        <Reveal>
          <div className="rounded-xl border bg-aw-surface/90 p-5 backdrop-blur-md">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor="plan-subject" className="flex items-center gap-2 text-[14px] font-medium text-aw-fg">
                <UserCheck size={17} className="text-aw-accent" />
                <span>Confirmed Research Subject</span>
              </label>
              <span className="font-aw-mono text-[12px] text-aw-muted">
                {plan.targetEntities?.map((t) => `${t.name}${t.hostPlatform ? ` on ${t.hostPlatform}` : ""}`).join(" · ")}
              </span>
            </div>
            <p className="mt-1 text-[13px] text-aw-muted">
              AWRA detected a platform-hosted profile, repository, or article. Confirm or refine the subject below so research stays focused on the subject—not the hosting platform.
            </p>
            <div className="mt-2.5 flex gap-2">
              <input
                id="plan-subject"
                value={plan.targetSubject ?? ""}
                onChange={(e) => setPlan({ ...plan, targetSubject: e.target.value })}
                placeholder="e.g. Jonathan Rony (godhasgivenJ)"
                className="h-10 min-w-0 flex-1 rounded-md border bg-aw-bg px-3.5 text-[15px] text-aw-fg outline-none focus:border-aw-muted"
              />
              <button
                type="button"
                onClick={() => setPlan(buildPlan({ ...base, answers, targetSubject: plan.targetSubject }))}
                className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-md border bg-aw-bg px-3.5 text-[14px] font-medium text-aw-fg hover:bg-aw-elevated"
              >
                <RefreshCw size={15} />
                <span>Update Queries</span>
              </button>
            </div>
          </div>
        </Reveal>
      )}

      <Reveal>
        <div className="rounded-xl border bg-aw-surface/90 p-5 backdrop-blur-md">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label htmlFor="plan-objective" className="text-[14px] font-medium text-aw-muted">
              Primary research objective · {plan.modeLabel}
            </label>
            <span className="font-aw-mono text-[13px] text-aw-muted">
              Length: {plan.detail} · Priority: {plan.priorityCategories.join(", ")}
            </span>
          </div>
          <input
            id="plan-objective"
            value={plan.objective}
            onChange={(e) => setPlan({ ...plan, objective: e.target.value })}
            className="mt-2 h-11 w-full rounded-md border bg-aw-bg px-3.5 text-[17px] font-medium text-aw-fg outline-none focus:border-aw-muted"
          />
        </div>
      </Reveal>

      <Reveal className="grid gap-5 lg:grid-cols-2">
        <PlanGroup
          icon={<ListChecks size={22} />}
          title="Topics to Investigate"
          subtitle="Click any item arrow to expand multi-line notes, edit, reorder, or add objectives"
          items={plan.topics}
          maxItems={30}
          onChange={(topics) => setPlan({ ...plan, topics })}
        />
        <PlanGroup
          icon={<Layers size={22} />}
          title="Expected Report Sections"
          subtitle="Controls the target section outline of your generated report"
          items={plan.sections}
          numbered
          maxItems={25}
          onChange={(sections) => setPlan({ ...plan, sections })}
        />
      </Reveal>

      <Reveal>
        <PlanGroup
          icon={<Search size={21} />}
          title="External Search Queries"
          subtitle={plan.options.external ? `Up to ${b.searches} targeted search query(s)` : "External web search disabled"}
          items={plan.searchQueries}
          maxItems={b.searches}
          defaultOpen={false}
          onChange={(searchQueries) => setPlan({ ...plan, searchQueries: searchQueries.slice(0, b.searches) })}
        />
      </Reveal>

      <Reveal>
        <div className="rounded-xl border bg-aw-surface/90 backdrop-blur-md">
          <button
            type="button"
            onClick={() => setQOpen((v) => !v)}
            aria-expanded={qOpen}
            className="flex w-full items-center justify-between px-5 py-4 text-left transition-colors hover:bg-aw-elevated/50"
          >
            <span className="flex items-center gap-3 text-[18px] font-medium">
              <SlidersHorizontal size={20} className="text-aw-accent" />
              <span>Optional Research Questionnaire</span>
            </span>
            <span className="text-[14px] text-aw-muted">{qOpen ? "Hide (skip)" : "Customize context"}</span>
          </button>
          {qOpen && (
            <div className="grid gap-4 border-t p-5 text-[15px] sm:grid-cols-2">
              {questionsFor(plan.mode).map((q) => (
                <label key={q.id} className="block">
                  <span className="text-[14px] text-aw-muted">{q.label}</span>
                  {q.kind === "choice" ? (
                    <select
                      value={answers[q.id] ?? ""}
                      onChange={(e) => setAnswers({ ...answers, [q.id]: e.target.value })}
                      className="mt-1.5 h-10 w-full rounded-md border bg-aw-bg px-3 text-[15px] text-aw-fg"
                    >
                      <option value="">—</option>
                      {q.options!.map((o) => (
                        <option key={o}>{o}</option>
                      ))}
                    </select>
                  ) : (
                    <input
                      value={answers[q.id] ?? ""}
                      onChange={(e) => setAnswers({ ...answers, [q.id]: e.target.value })}
                      maxLength={500}
                      className="mt-1.5 h-10 w-full rounded-md border bg-aw-bg px-3 text-[15px] text-aw-fg outline-none focus:border-aw-muted"
                    />
                  )}
                </label>
              ))}
              <div className="sm:col-span-2">
                <button
                  type="button"
                  onClick={() => setPlan(buildPlan({ ...base, answers }))}
                  className="inline-flex h-10 items-center gap-2 rounded-md border bg-aw-bg px-4 text-[15px] hover:bg-aw-elevated"
                >
                  <RefreshCw size={16} />
                  <span>Rebuild Plan from Answers</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </Reveal>

      <div className="flex flex-wrap items-center justify-between gap-4 pt-2">
        <p className="font-aw-mono text-[13px] text-aw-muted">
          Sites: {plan.sites.join(", ")} · Budget: {b.pages}p / {b.searches}s / {b.aiAttempts} AI
        </p>
        <button
          type="button"
          onClick={() => onStart(answers)}
          className="inline-flex h-12 items-center gap-2.5 rounded-lg bg-aw-accent px-6 text-[17px] font-medium text-white shadow-lg shadow-black/20 transition-all hover:brightness-110"
        >
          <span>{mock ? "Run Mock Preview" : "Start Research"}</span>
          <ArrowRight size={21} />
        </button>
      </div>
    </div>
  );
}
