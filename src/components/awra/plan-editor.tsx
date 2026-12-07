"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight, Plus, RefreshCw, X } from "lucide-react";
import { loadPlanForContext, loadResearchDraft, saveSessionPlanDraft } from "@/lib/awra/draft";
import { buildObjectiveQuery, buildPlan, detectAmbiguousObjectives, mapObjectiveToSections, questionsForObjective, questionsFor } from "@/lib/awra/modes";
import type { ModeId, Plan, RequestInput, ResearchObjective } from "@/lib/awra/schema";
import { Reveal } from "./reveal";

function PlanGroup({
  title,
  subtitle,
  items,
  onChange,
  numbered = false,
  maxItems = 30,
  defaultOpen = true,
}: {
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
    <section className="rounded-lg border border-aw-border/80 bg-aw-surface/90 backdrop-blur-md">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-3 px-5 py-3.5 text-left transition-colors hover:bg-aw-elevated/40"
      >
        <div>
          <h2 className="text-[17px] font-medium tracking-[-0.015em] text-aw-fg">{title}</h2>
          {subtitle && <p className="mt-0.5 text-[13px] text-aw-muted">{subtitle}</p>}
        </div>
        <div className="flex items-center gap-2.5 text-aw-muted">
          <span className="font-aw-mono text-[12px]">{items.length}</span>
          {open ? <ChevronDown size={17} /> : <ChevronRight size={17} />}
        </div>
      </button>

      {open && (
        <div className="border-t border-aw-border/70 px-5 py-3.5">
          {items.length === 0 ? (
            <p className="py-2 text-[14px] text-aw-muted">No items configured. Add an item below.</p>
          ) : (
            <ul className="max-h-[380px] divide-y divide-aw-border/60 overflow-y-auto pr-1">
              {items.map((t, i) => {
                const isExpanded = expandedIdx === i;
                return (
                  <li key={i} className="py-1.5">
                    <div className="flex items-start gap-2">
                      <button
                        type="button"
                        onClick={() => setExpandedIdx(isExpanded ? null : i)}
                        aria-label={isExpanded ? `Collapse ${title} ${i + 1}` : `Expand ${title} ${i + 1}`}
                        title={isExpanded ? "Collapse" : "Expand for multi-line editing"}
                        className="mt-1.5 flex h-6 w-6 shrink-0 items-center justify-center rounded text-aw-muted hover:bg-aw-elevated hover:text-aw-fg"
                      >
                        {numbered ? (
                          <span className="font-aw-mono text-[12px]">{i + 1}.</span>
                        ) : isExpanded ? (
                          <ChevronDown size={14} />
                        ) : (
                          <ChevronRight size={14} />
                        )}
                      </button>

                      {isExpanded ? (
                        <textarea
                          value={t}
                          rows={3}
                          aria-label={`${title} ${i + 1}`}
                          onChange={(e) => onChange(items.map((x, j) => (j === i ? e.target.value : x)))}
                          className="min-w-0 flex-1 resize-y bg-transparent py-1 text-[15px] leading-relaxed text-aw-fg outline-none"
                        />
                      ) : (
                        <input
                          value={t}
                          aria-label={`${title} ${i + 1}`}
                          onChange={(e) => onChange(items.map((x, j) => (j === i ? e.target.value : x)))}
                          className="h-9 min-w-0 flex-1 bg-transparent text-[15px] text-aw-fg outline-none"
                        />
                      )}

                      <button
                        type="button"
                        onClick={() => onChange(items.filter((_, j) => j !== i))}
                        aria-label={`Remove ${title} ${i + 1}`}
                        className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-aw-muted transition-colors hover:bg-aw-elevated hover:text-aw-accent"
                      >
                        <X size={15} />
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
              className="mt-3 flex gap-2 border-t border-aw-border/60 pt-3"
            >
              <input
                value={draft}
                data-plan-add="true"
                onChange={(e) => setDraft(e.target.value)}
                placeholder={`Add to ${title.toLowerCase()}…`}
                aria-label={`Add to ${title}`}
                className="h-9 min-w-0 flex-1 rounded-md border bg-aw-bg/80 px-3 text-[14px] text-aw-fg outline-none placeholder:text-aw-muted/60 focus:border-aw-muted"
              />
              <button
                type="submit"
                aria-label={`Add ${title}`}
                className="inline-flex h-9 items-center gap-1 rounded-md border bg-aw-bg/80 px-3 text-[14px] text-aw-fg transition-colors hover:bg-aw-elevated"
              >
                <Plus size={15} />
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
  sessionId,
  targetKey,
  contextKey,
  onStart,
  onSwitchMode,
}: {
  base: RequestInput;
  plan: Plan;
  setPlan: (p: Plan) => void;
  mock: boolean;
  sessionId: string;
  targetKey: string;
  contextKey: string;
  onStart: (answers: Record<string, string>) => void;
  onSwitchMode?: (modeId: ModeId) => void;
}) {
  const [answers, setAnswers] = useState<Record<string, string>>(() => {
    if (mock) return {};
    const cached = loadPlanForContext(contextKey, targetKey);
    if (cached?.answers) return cached.answers;
    const draft = loadResearchDraft(targetKey);
    return draft && draft.targetKey === targetKey && draft.sessionId === sessionId ? draft.answers : {};
  });
  const [qOpen, setQOpen] = useState(false);
  const submittedRef = useRef(false);
  const b = plan.budget;
  const hasPlatformTarget = Boolean(plan.targetEntities?.some((t) => t.isPlatformHosted || t.ambiguous));
  const canStart = plan.sites.length > 0 && plan.objective.trim().length > 0;

  const triggerStart = useCallback(() => {
    if (submittedRef.current || !canStart) return;
    submittedRef.current = true;
    onStart(answers);
    setTimeout(() => {
      submittedRef.current = false;
    }, 1000);
  }, [answers, canStart, onStart]);

  // Stage 2 keyboard submission: Enter starts research (except inside textareas, dropdowns, buttons, add-item inputs, or IME)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Enter" || e.isComposing || e.shiftKey) return;
      if (e.metaKey || e.ctrlKey) {
        e.preventDefault();
        triggerStart();
        return;
      }
      const target = e.target as HTMLElement | null;
      if (target) {
        const tag = target.tagName;
        if (
          tag === "TEXTAREA" ||
          tag === "SELECT" ||
          tag === "BUTTON" ||
          tag === "A" ||
          tag === "SUMMARY" ||
          target.isContentEditable ||
          target.dataset.planAdd === "true" ||
          target.closest('[role="listbox"], [role="option"], [role="menu"]')
        ) {
          return;
        }
      }
      e.preventDefault();
      triggerStart();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [triggerStart]);

  // Persist edited plan fields & questionnaire answers strictly under this session & contextKey (debounced)
  useEffect(() => {
    if (mock || !targetKey || !contextKey) return;
    const timer = setTimeout(() => {
      saveSessionPlanDraft(sessionId, targetKey, contextKey, {
        answers,
        targetSubject: plan.targetSubject,
        editedObjective: plan.objective,
        editedTopics: plan.topics,
        editedObjectives: plan.objectives,
        editedSections: plan.sections,
        editedSearchQueries: plan.searchQueries,
      });
    }, 260);
    return () => clearTimeout(timer);
  }, [mock, sessionId, targetKey, contextKey, answers, plan.targetSubject, plan.objective, plan.topics, plan.objectives, plan.sections, plan.searchQueries]);

  // Preserve canonical ResearchObjective metadata (IDs, user_added, removed, sectionMapping, queries) on topic edits
  function updateTopicsCanonical(nextTopics: string[]) {
    const primaryEntity = plan.targetEntities?.[0];
    const entityName = primaryEntity?.name ?? plan.targetSubject ?? plan.sites[0] ?? "the target";
    const existing = plan.objectives ?? [];
    const activeExisting = existing.filter((o) => !o.removed);
    const nextSections = [...plan.sections];
    const nextQueries = [...plan.searchQueries];

    const updatedObjectives: ResearchObjective[] = [];
    const usedIds = new Set<string>();

    // Map each active topic back to existing objective or create a new user_added objective
    nextTopics.forEach((text, idx) => {
      const exact = activeExisting.find((o) => !usedIds.has(o.id) && o.text === text);
      if (exact) {
        usedIds.add(exact.id);
        updatedObjectives.push(exact);
        return;
      }
      // In-place edit when array length is unchanged
      if (nextTopics.length === activeExisting.length && activeExisting[idx] && !usedIds.has(activeExisting[idx].id)) {
        const prev = activeExisting[idx];
        usedIds.add(prev.id);
        updatedObjectives.push({
          ...prev,
          text,
          source: "user_edited",
          questions: questionsForObjective(text, entityName),
          sectionMapping: mapObjectiveToSections(text, nextSections),
        });
        return;
      }
      // Brand new user-added objective
      const id = `obj_user_${Date.now().toString(36)}_${idx}`;
      const sectionMapping = mapObjectiveToSections(text, nextSections);
      for (const sec of sectionMapping) {
        if (!nextSections.some((s) => s.toLowerCase() === sec.toLowerCase())) {
          nextSections.push(sec);
        }
      }
      const newObj: ResearchObjective = {
        id,
        text,
        source: "user_added",
        priority: "high",
        removed: false,
        questions: questionsForObjective(text, entityName),
        sectionMapping,
      };
      updatedObjectives.push(newObj);
      if (primaryEntity) {
        const pq = buildObjectiveQuery(newObj, primaryEntity);
        if (!nextQueries.some((q) => q.toLowerCase() === pq.query.toLowerCase())) {
          if (nextQueries.length < plan.budget.searches) nextQueries.unshift(pq.query);
          else if (nextQueries.length > 0) nextQueries[nextQueries.length - 1] = pq.query;
        }
      }
    });

    // Retain explicitly removed objectives with `removed: true` so backend merges honor user removals
    for (const prev of existing) {
      if (!usedIds.has(prev.id)) {
        updatedObjectives.push({ ...prev, removed: true });
      }
    }

    const primaryEnt = plan.targetEntities?.[0];
    const nextClarifications = primaryEnt
      ? detectAmbiguousObjectives(updatedObjectives, primaryEnt)
      : [];
    setPlan({
      ...plan,
      topics: nextTopics,
      objectives: updatedObjectives,
      sections: nextSections.slice(0, 25),
      searchQueries: nextQueries.slice(0, plan.budget.searches),
      objectiveClarifications: nextClarifications.length ? nextClarifications : undefined,
    });
  }

  function applyObjectiveClarification(objectiveText: string, chosenInterpretation: string | null) {
    const primaryEnt = plan.targetEntities?.[0];
    const remaining = (plan.objectiveClarifications ?? []).filter((c) => c.objectiveText !== objectiveText);
    if (!chosenInterpretation) {
      // User explicitly confirmed keeping the topic as written
      setPlan({
        ...plan,
        objectiveClarifications: remaining.length ? remaining : undefined,
      });
      return;
    }
    const nextTopics = plan.topics.map((t) =>
      t.toLowerCase().includes(objectiveText.toLowerCase()) ? `Primary Focus: ${chosenInterpretation}` : t,
    );
    const nextObjectives = (plan.objectives ?? []).map((o) =>
      o.text.toLowerCase().includes(objectiveText.toLowerCase())
        ? {
            ...o,
            text: `Primary Focus: ${chosenInterpretation}`,
            questions: questionsForObjective(chosenInterpretation, primaryEnt?.name ?? plan.targetSubject ?? "the target"),
            sectionMapping: mapObjectiveToSections(chosenInterpretation, plan.sections),
          }
        : o,
    );
    const nextSections = plan.sections.map((s) =>
      s.toLowerCase() === objectiveText.toLowerCase() ? chosenInterpretation.slice(0, 64) : s,
    );
    setPlan({
      ...plan,
      topics: nextTopics,
      objectives: nextObjectives,
      sections: nextSections,
      objectiveClarifications: remaining.length ? remaining : undefined,
    });
  }

  return (
    <div className="mt-7 space-y-4">
      <Reveal>
        <p className="text-[13.5px] text-aw-muted">
          {mock
            ? "Mock preview mode — uses local sample data only with no external API requests."
            : `Per-report budget: ${b.pages} pages · ${b.searches} searches · ${b.aiAttempts} AI attempts${plan.options.pdf ? ` · up to ${b.pdfs} PDFs` : ""}`}
        </p>
      </Reveal>

      {plan.entityProfileSummary && (
        <Reveal>
          <p className="font-aw-mono text-[12px] text-aw-muted">
            Detected entity type: <span className="text-aw-fg">{plan.entityProfileSummary}</span>
          </p>
        </Reveal>
      )}

      {plan.objectiveClarifications && plan.objectiveClarifications.length > 0 && (
        <Reveal>
          <div className="space-y-3 rounded-lg border border-amber-500/45 bg-aw-surface/92 p-4 text-[14px] backdrop-blur-md">
            {plan.objectiveClarifications.map((clar) => (
              <div key={clar.objectiveText} className="space-y-2">
                <p className="font-medium text-aw-fg">Clarify custom objective: “{clar.objectiveText}”</p>
                <p className="text-[13px] text-aw-muted">{clar.reason}</p>
                <div className="flex flex-wrap gap-2 pt-1">
                  {clar.suggestedInterpretations.map((opt) => (
                    <button
                      key={opt}
                      type="button"
                      onClick={() => applyObjectiveClarification(clar.objectiveText, opt)}
                      className="rounded-md border bg-aw-bg/80 px-3 py-1.5 text-left text-[13px] text-aw-fg transition-colors hover:border-aw-accent hover:bg-aw-elevated"
                    >
                      {opt}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => applyObjectiveClarification(clar.objectiveText, null)}
                    className="rounded-md border border-dashed px-3 py-1.5 text-[13px] text-aw-muted transition-colors hover:text-aw-fg"
                  >
                    Keep as written
                  </button>
                </div>
              </div>
            ))}
          </div>
        </Reveal>
      )}

      {plan.suggestedMode && onSwitchMode && (
        <Reveal>
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-aw-border/80 bg-aw-surface/90 px-4 py-3 text-[14px] backdrop-blur-md">
            <p className="text-aw-muted">{plan.suggestedMode.reason}</p>
            <button
              type="button"
              onClick={() => onSwitchMode(plan.suggestedMode!.id)}
              className="shrink-0 font-medium text-aw-accent transition-opacity hover:opacity-80"
            >
              Switch to {plan.suggestedMode.label}
            </button>
          </div>
        </Reveal>
      )}

      {hasPlatformTarget && (
        <Reveal>
          <div className="rounded-lg border border-aw-border/80 bg-aw-surface/90 p-5 backdrop-blur-md">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor="plan-subject" className="text-[14px] font-medium text-aw-fg">
                Confirmed Research Subject
              </label>
              <span className="font-aw-mono text-[12px] text-aw-muted">
                {plan.targetEntities?.map((t) => `${t.name}${t.hostPlatform ? ` on ${t.hostPlatform}` : ""}`).join(" · ")}
              </span>
            </div>
            <p className="mt-1 text-[13px] text-aw-muted">
              Confirm or refine the subject so research focuses on the subject rather than the hosting platform.
            </p>
            <div className="mt-2.5 flex gap-2">
              <input
                id="plan-subject"
                value={plan.targetSubject ?? ""}
                onChange={(e) => setPlan({ ...plan, targetSubject: e.target.value })}
                placeholder="Subject name or identifier"
                className="h-9 min-w-0 flex-1 rounded-md border bg-aw-bg/80 px-3 text-[14.5px] text-aw-fg outline-none focus:border-aw-muted"
              />
              <button
                type="button"
                onClick={() =>
                  setPlan(
                    buildPlan({
                      ...base,
                      answers,
                      targetSubject: plan.targetSubject,
                      plan: {
                        objective: plan.objective,
                        targetSubject: plan.targetSubject,
                        objectives: plan.objectives,
                        sections: plan.sections,
                        scopeAction: "merge",
                      },
                    }),
                  )
                }
                className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-md border bg-aw-bg/80 px-3 text-[13.5px] text-aw-fg hover:bg-aw-elevated"
              >
                <RefreshCw size={14} />
                <span>Update queries</span>
              </button>
            </div>
          </div>
        </Reveal>
      )}

      <Reveal>
        <div className="rounded-lg border border-aw-border/80 bg-aw-surface/90 p-5 backdrop-blur-md">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label htmlFor="plan-objective" className="text-[13.5px] text-aw-muted">
              Research objective · {plan.modeLabel}
            </label>
            <span className="font-aw-mono text-[12px] text-aw-muted">
              {plan.detail}
            </span>
          </div>
          <input
            id="plan-objective"
            value={plan.objective}
            onChange={(e) => setPlan({ ...plan, objective: e.target.value })}
            className="mt-2 h-10 w-full rounded-md border bg-aw-bg/80 px-3 text-[15.5px] font-medium text-aw-fg outline-none focus:border-aw-muted"
          />
        </div>
      </Reveal>

      <Reveal className="grid gap-4 lg:grid-cols-2">
        <PlanGroup
          title="Topics to investigate"
          subtitle="Edit, expand, or remove objectives before running"
          items={plan.topics}
          maxItems={30}
          onChange={updateTopicsCanonical}
        />
        <PlanGroup
          title="Expected report sections"
          subtitle="Target section structure for the report"
          items={plan.sections}
          numbered
          maxItems={25}
          onChange={(sections) => setPlan({ ...plan, sections })}
        />
      </Reveal>

      <Reveal>
        <PlanGroup
          title="External search queries"
          subtitle={plan.options.external ? `Up to ${b.searches} targeted search query(s)` : "External web search disabled"}
          items={plan.searchQueries}
          maxItems={b.searches}
          defaultOpen={false}
          onChange={(searchQueries) => setPlan({ ...plan, searchQueries: searchQueries.slice(0, b.searches) })}
        />
      </Reveal>

      <Reveal>
        <div className="rounded-lg border border-aw-border/80 bg-aw-surface/90 backdrop-blur-md">
          <button
            type="button"
            onClick={() => setQOpen((v) => !v)}
            aria-expanded={qOpen}
            className="flex w-full items-center justify-between px-5 py-3.5 text-left transition-colors hover:bg-aw-elevated/40"
          >
            <span className="text-[16px] font-medium text-aw-fg">Research context (optional)</span>
            <span className="text-[13.5px] text-aw-muted">{qOpen ? "Hide" : "Customize"}</span>
          </button>
          {qOpen && (
            <div className="grid gap-4 border-t border-aw-border/70 p-5 text-[14.5px] sm:grid-cols-2">
              {questionsFor(plan.mode).map((q) => (
                <label key={q.id} className="block">
                  <span className="text-[13.5px] text-aw-muted">{q.label}</span>
                  {q.kind === "choice" ? (
                    <select
                      value={answers[q.id] ?? ""}
                      onChange={(e) => setAnswers({ ...answers, [q.id]: e.target.value })}
                      className="mt-1.5 h-9 w-full rounded-md border bg-aw-bg/80 px-3 text-[14px] text-aw-fg"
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
                      className="mt-1.5 h-9 w-full rounded-md border bg-aw-bg/80 px-3 text-[14px] text-aw-fg outline-none focus:border-aw-muted"
                    />
                  )}
                </label>
              ))}
              <div className="sm:col-span-2">
                <button
                  type="button"
                  onClick={() =>
                    setPlan(
                      buildPlan({
                        ...base,
                        answers,
                        targetSubject: plan.targetSubject,
                        plan: {
                          objectives: plan.objectives,
                          sections: plan.sections,
                          scopeAction: "merge",
                        },
                      }),
                    )
                  }
                  className="inline-flex h-9 items-center gap-1.5 rounded-md border bg-aw-bg/80 px-3.5 text-[14px] hover:bg-aw-elevated"
                >
                  <RefreshCw size={14} />
                  <span>Rebuild plan</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </Reveal>

      <div className="flex flex-wrap items-center justify-between gap-4 pt-2">
        <p className="font-aw-mono text-[12px] text-aw-muted">
          {plan.sites.join(" · ")}
        </p>
        <button
          type="button"
          disabled={!canStart}
          onClick={triggerStart}
          title={mock ? "Run mock preview (Enter)" : "Start research (Enter)"}
          className="inline-flex h-10 items-center rounded-md bg-aw-accent px-5 text-[14.5px] font-medium text-white transition-colors hover:bg-aw-accent-hover disabled:opacity-45"
        >
          {mock ? "Run mock preview" : "Start research"}
        </button>
      </div>
    </div>
  );
}
