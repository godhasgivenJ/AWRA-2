import { z } from "zod";
import { BUDGETS, buildPlan, extraSites, hostOf, resolveEntityInfo, resolveReportLengthSpec } from "../modes.ts";
import {
  ReportSchema,
  RequestSchema,
  type Counters,
  type LastAiError,
  type Plan,
  type ProgressEvent,
  type Report,
  type ResearchRequest,
  type Stage,
  type WarningCategory,
} from "../schema.ts";
import { generate, type AiAttempt } from "./ai.ts";
import { Budget } from "./budget.ts";
import { discoverPages, type Discovery } from "./discover.ts";
import { hasConfiguredAiProvider } from "./env.ts";
import { AwraError, isAwraError } from "./errors.ts";
import { buildEvidence, type Passage } from "./evidence.ts";
import { discoverDocuments, extractPage, extractPdf, pageToSource, type ExtractedPage, type PublicDocument } from "./extract.ts";
import {
  assembleReport,
  buildUserMessage,
  GEMINI_REPORT_JSON_SCHEMA,
  mergeAiReports,
  parseAiReport,
  SYSTEM_PROMPT,
  type AiReportT,
} from "./report.ts";
import { parsePublicUrl } from "./security.ts";
import { snippetSource, SourceStore, type Completeness, type ExtractionMethod, type ResearchSource, type SourceType } from "./source.ts";
import { webSearch } from "./search.ts";
import { detectConflicts } from "./verify.ts";

type Fetch = typeof fetch;
/** Injection points so the pipeline can be validated with local fixtures (no network). */
export type Deps = {
  fetchImpl?: Fetch;
  fetchPage?: (url: string) => Promise<ExtractedPage>;
  discover?: (home: ExtractedPage) => Promise<Discovery>;
  fetchPdf?: (d: PublicDocument) => Promise<ResearchSource>;
  maxDurationMs?: number;
};
export type Outcome = {
  status: "completed" | "partial" | "failed" | "cancelled";
  report?: Report;
  error?: { code: string; message: string };
};

const DISC = {
  website_summary: "general",
  company_profile: "company",
  product_pricing: "product",
  competitor: "competitor",
  comparison: "competitor",
  business_model: "company",
  swot: "general",
  positioning: "competitor",
  brand: "company",
  tech_stack: "general",
  trust: "company",
  custom: "general",
} as const;

const SIZES = {
  quick: { chars: 14_000, per: 5 },
  standard: { chars: 26_000, per: 7 },
  deep: { chars: 42_000, per: 9 },
} as const;

const RESERVE = {
  quick: { pdf: 0, indep: 0 },
  standard: { pdf: 1, indep: 1 },
  deep: { pdf: 2, indep: 2 },
} as const;

const withScheme = (u: string) => (/^https?:\/\//i.test(u.trim()) ? u.trim() : "https://" + u.trim());

/** Checks whether meaningful evidence gaps remain across independent corroboration, pricing, reviews, or recency. */
function hasRemainingSearchGaps(sources: ResearchSource[], domains: string[], queryIdx: number): boolean {
  if (queryIdx === 0) return true; // Always run first query when external search is enabled
  const indep = sources.filter((s) => !domains.some((d) => s.domain === d || s.domain.endsWith("." + d)));
  if (indep.length < 2) return true;
  const allText = sources.map((s) => s.text).join("\n");
  const hasPricing = /(?:US\$|\$|€|£|₹|\b(?:USD|EUR|GBP)\s?)\d/.test(allText);
  const hasRecentDates = /\b(202[4-9])\b/.test(allText);
  const hasReviewOrNews = indep.some((s) => s.type === "independent_review" || s.type === "news_article");
  return !hasPricing || !hasRecentDates || !hasReviewOrNews || indep.length < queryIdx + 2;
}

/** Shared AI synthesis runner supporting schema validation, provider-aware sizing, and bounded section batching. */
async function executeAiSynthesis(params: {
  plan: Plan;
  req: ResearchRequest;
  sources: ResearchSource[];
  passages: Passage[];
  conflicts: ReturnType<typeof detectConflicts>;
  domains: string[];
  budget: Budget;
  fetchImpl?: Fetch;
  warn: (m: string, category?: WarningCategory, userMessage?: string) => void;
}): Promise<{
  ai: AiReportT | null;
  aiAttempts: Report["usage"]["aiAttempts"];
  partialReason?: string;
  lastError?: LastAiError;
  truncatedOutput: boolean;
  batchedCalls: number;
}> {
  const { plan, req, sources, passages, conflicts, domains, budget, fetchImpl, warn } = params;
  const lengthSpec = resolveReportLengthSpec(req.reportLength, req.customLength);
  const today = new Date().toISOString().slice(0, 10);
  let ai: AiReportT | null = null;
  let aiAttempts: Report["usage"]["aiAttempts"] = [];
  let partialReason: string | undefined;
  let lastError: LastAiError | undefined;
  let truncatedOutput = false;
  let batchedCalls = 0;

  // Decide whether to split sections into 2 bounded batches for Comprehensive / 3,200w+ targets when budget has >= 2 AI calls
  const shouldBatchUpfront =
    lengthSpec.batchRecommended &&
    plan.sections.length >= 8 &&
    budget.limits.ai - budget.used.ai >= 2 &&
    passages.length >= 10;

  const firstSections = shouldBatchUpfront ? plan.sections.slice(0, Math.ceil(plan.sections.length / 2)) : plan.sections;
  const remainingSections = shouldBatchUpfront ? plan.sections.slice(Math.ceil(plan.sections.length / 2)) : [];

  for (const correction of [false, true]) {
    if (budget.signal.aborted || !budget.canUse("ai")) break;
    try {
      const r = await generate(
        {
          system: SYSTEM_PROMPT,
          user: buildUserMessage({
            plan,
            req,
            sources,
            passages,
            conflicts,
            domains,
            today,
            correction,
            sectionSubset: firstSections,
          }),
          userForProvider: ({ maxInputChars }) =>
            buildUserMessage({
              plan,
              req,
              sources,
              passages,
              conflicts,
              domains,
              today,
              correction,
              maxInputChars,
              sectionSubset: firstSections,
            }),
          json: true,
          geminiJsonSchema: GEMINI_REPORT_JSON_SCHEMA,
          maxOutputTokens: lengthSpec.maxOutputTokens,
          timeoutMs: 90_000,
        },
        budget,
        { fetchImpl },
      );
      aiAttempts = [...aiAttempts, ...r.attempts];
      batchedCalls++;
      truncatedOutput = !!r.truncated;
      if (r.attempts.some((a) => !a.ok)) {
        warn(
          `AI fallback succeeded on ${r.provider}/${r.model}`,
          "provider_recoverable",
          "Switching to an alternative AI provider...",
        );
      }
      ai = parseAiReport(r.json);
      if (ai) break;
      warn(
        "AI output did not match the report schema" + (correction ? "" : "; requesting one correction"),
        "provider_recoverable",
        "Refining structured report format...",
      );
    } catch (e) {
      if (!isAwraError(e)) throw e;
      if (e.code === "CANCELLED") throw e;
      const errAttempts = (e as AwraError & { attempts?: AiAttempt[] }).attempts;
      if (errAttempts?.length) aiAttempts = [...aiAttempts, ...errAttempts];
      lastError = {
        code: e.code,
        message: e.message,
        provider: e.opts.provider,
        model: e.opts.model,
        status: e.opts.status,
        providerCode: e.opts.providerCode,
        invalidField: e.opts.invalidField,
        attempt: e.opts.attempt,
      };
      partialReason =
        e.code === "BUDGET_EXHAUSTED"
          ? "AI request budget exhausted"
          : `AI analysis unavailable (${e.code}${e.opts.provider ? ` · ${e.opts.provider}` : ""}${e.opts.model ? `/${e.opts.model}` : ""}${e.opts.status ? ` HTTP ${e.opts.status}` : ""}): ${e.message}`;
      warn(partialReason, "blocking", "AI analysis could not be completed. Collected sources have been preserved.");
      break;
    }
  }

  // Bounded 2nd batch if upfront batching was planned OR if single-call output hit token truncation with uncovered sections
  const coveredLower = new Set((ai?.sections ?? []).map((s) => s.heading.toLowerCase().trim()));
  const tailSections =
    remainingSections.length > 0
      ? remainingSections
      : ai && truncatedOutput
        ? plan.sections.filter((h) => !coveredLower.has(h.toLowerCase().trim())).slice(0, 8)
        : [];

  if (ai && tailSections.length > 0 && !budget.signal.aborted && budget.canUse("ai")) {
    try {
      const r2 = await generate(
        {
          system: SYSTEM_PROMPT,
          user: buildUserMessage({
            plan,
            req,
            sources,
            passages,
            conflicts,
            domains,
            today,
            sectionSubset: tailSections,
            claimRefPrefix: "b_c",
            omitSummaryAndFindings: true,
          }),
          userForProvider: ({ maxInputChars }) =>
            buildUserMessage({
              plan,
              req,
              sources,
              passages,
              conflicts,
              domains,
              today,
              sectionSubset: tailSections,
              claimRefPrefix: "b_c",
              omitSummaryAndFindings: true,
            }),
          json: true,
          geminiJsonSchema: GEMINI_REPORT_JSON_SCHEMA,
          maxOutputTokens: Math.min(lengthSpec.maxOutputTokens, 9_500),
          timeoutMs: 90_000,
        },
        budget,
        { fetchImpl },
      );
      aiAttempts = [...aiAttempts, ...r2.attempts];
      batchedCalls++;
      const cont = parseAiReport(r2.json);
      if (cont) {
        ai = mergeAiReports(ai, cont);
        truncatedOutput = !!r2.truncated;
      }
    } catch (e) {
      if (isAwraError(e) && e.code === "CANCELLED") throw e;
      if (isAwraError(e)) {
        const errAttempts = (e as AwraError & { attempts?: AiAttempt[] }).attempts;
        if (errAttempts?.length) aiAttempts = [...aiAttempts, ...errAttempts];
        warn(`Continuation section batch skipped (${e.code}); keeping primary analysed sections`);
      }
    }
  }

  if (!ai && !partialReason) partialReason = "AI output was invalid after correction";
  return { ai, aiAttempts, partialReason, lastError, truncatedOutput, batchedCalls };
}

export async function runResearch(
  raw: unknown,
  emit: (e: ProgressEvent) => void,
  signal?: AbortSignal,
  deps: Deps = {},
): Promise<Outcome> {
  let budget = new Budget("quick");
  let found = 0;
  const store = new SourceStore();
  const failures: { url: string; code: string }[] = [];
  const docsSeen: PublicDocument[] = [];
  const counters = (): Counters => ({
    pagesDiscovered: found,
    pagesAttempted: budget.used.page,
    pagesRetrieved: budget.pagesRetrieved,
    sources: store.all().length,
    used: { ...budget.used },
    limits: { ...budget.limits },
  });
  const stage = (s: Stage, label: string, detail?: string) => emit({ type: "stage", stage: s, label, detail, counters: counters() });
  const warn = (m: string, category: WarningCategory = "source_noncritical", userMessage?: string) => {
    if (!budget.warnings.includes(m)) budget.warnings.push(m);
    emit({ type: "warning", message: m, category, userMessage });
  };
  const fail = (code: string, message: string, s: Stage = "failed"): Outcome => {
    stage(s, message);
    emit({ type: "error", error: { code, message } });
    return { status: s === "cancelled" ? "cancelled" : "failed", error: { code, message } };
  };

  stage("understanding", "Understanding request");
  const parsed = RequestSchema.safeParse(raw);
  if (!parsed.success) {
    return fail(
      "INVALID_REQUEST",
      "Invalid research request: " +
        parsed.error.issues
          .slice(0, 3)
          .map((i) => i.path.join(".") + " " + i.message)
          .join("; "),
    );
  }
  const req: ResearchRequest = parsed.data;
  let sites: string[];
  try {
    req.url = withScheme(req.url);
    req.extraUrls = req.extraUrls.map(withScheme);
    sites = [req.url, ...extraSites(req).map(withScheme)].map((u) => parsePublicUrl(u).toString());
  } catch (e) {
    return fail(isAwraError(e) ? e.code : "INVALID_URL", isAwraError(e) ? e.message : "Invalid URL");
  }

  budget = new Budget(req.depth);
  let timedOut = false;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  const onAbort = () => budget.cancel();
  signal?.addEventListener("abort", onAbort, { once: true });
  if (deps.maxDurationMs && deps.maxDurationMs > 0) {
    deadline = setTimeout(() => {
      timedOut = true;
      budget.cancel();
    }, deps.maxDurationMs);
  }

  if (!hasConfiguredAiProvider()) {
    if (deadline) clearTimeout(deadline);
    signal?.removeEventListener("abort", onAbort);
    return fail(
      "MISSING_API_KEY",
      "No approved free-tier AI provider is configured (GEMINI_API_KEY, GROQ_API_KEY, or OPENROUTER_API_KEY). No requests were made.",
    );
  }

  const domains = sites.map((u) => hostOf(u));
  const site = (u: string) => hostOf(u);
  const cancelled = () => budget.signal.aborted;
  const usage = (aiAttempts: Report["usage"]["aiAttempts"]): Report["usage"] => ({
    limits: { ...budget.limits },
    used: { ...budget.used },
    pagesRetrieved: budget.pagesRetrieved,
    estInputTokens: budget.estInputTokens,
    reportedTokens: budget.reportedUsage.total,
    aiAttempts,
  });
  let plan!: Plan;
  let aiAttempts: Report["usage"]["aiAttempts"] = [];

  try {
    stage("planning", "Preparing research plan...");
    plan = buildPlan({ ...req, url: sites[0], extraUrls: sites.slice(1) });
    plan.sites = sites;
    const terms = [...plan.topics.slice(0, 6)];

    const getPage = async (u: string) => {
      if (!deps.fetchPage) return extractPage(u, budget, { fetchImpl: deps.fetchImpl });
      budget.consume("page");
      const p = await deps.fetchPage(u);
      budget.pagesRetrieved++;
      return p;
    };
    const tryPage = async (u: string, origin: ResearchSource["origin"]) => {
      try {
        const p = await getPage(u);
        const s = pageToSource(p, site(u) === domains[0] ? domains[0] : hostOf(u), origin, terms);
        if (plan.mode === "tech_stack" && p.techHints.length) {
          s.text += "\nDetected technology indicators in page markup: " + p.techHints.join(", ");
        }
        if (p.documentLinks.length) docsSeen.push(...discoverDocuments(p, 6));
        return { page: p, source: s };
      } catch (e) {
        if (isAwraError(e) && e.code === "CANCELLED") throw e;
        if (isAwraError(e) && e.code === "BUDGET_EXHAUSTED") return null;
        failures.push({ url: u, code: isAwraError(e) ? e.code : "EXTRACTION_FAILED" });
        // Category A: non-critical source failure — logged internally & in final report limitations, hidden from primary progress UI
        warn(`Could not read ${hostOf(u)}${new URL(u).pathname} (${isAwraError(e) ? e.code : "error"})`, "source_noncritical");
        return null;
      }
    };

    // ---- Discover + extract official pages ----
    stage("discovering", "Discovering relevant information...", sites.map(hostOf).join(", "));
    const homes: ExtractedPage[] = [];
    for (const u of sites) {
      if (cancelled()) throw new AwraError("CANCELLED", "cancelled");
      const r = await tryPage(u, "user_provided");
      if (r) {
        homes.push(r.page);
        store.add(r.source);
      }
    }

    // Enrich entity anchor with organization/brand metadata discovered on homepage (when queries weren't manually edited)
    const primaryEntity = resolveEntityInfo(
      sites[0],
      homes[0]?.entityOrg,
      homes[0]?.entityName || homes[0]?.title,
    );
    if (!req.plan?.searchQueries && homes[0] && (homes[0].entityOrg || homes[0].entityName)) {
      const refreshed = buildPlan(
        { ...req, url: sites[0], extraUrls: sites.slice(1) },
        { org: homes[0].entityOrg, title: homes[0].entityName || homes[0].title },
      );
      plan.searchQueries = refreshed.searchQueries;
    }

    const cand: string[][] = [];
    for (const h of homes) {
      try {
        const d = await (deps.discover ? deps.discover(h) : discoverPages(h, DISC[req.mode], budget, { limit: 24 }));
        d.warnings.forEach((w) => warn(w, "source_noncritical"));
        cand.push(d.candidates.map((c) => c.url));
      } catch (e) {
        if (isAwraError(e) && e.code === "CANCELLED") throw e;
      }
    }
    const merged: string[] = [];
    const seenU = new Set(sites);
    for (let i = 0; merged.length < 60 && cand.some((c) => i < c.length); i++) {
      for (const c of cand) {
        if (c[i] && !seenU.has(c[i])) {
          seenU.add(c[i]);
          merged.push(c[i]);
        }
      }
    }
    found = merged.length;
    const R = RESERVE[req.depth];
    const pdfReserve = req.pdf ? Math.min(R.pdf, budget.limits.pdf) : 0;
    const indepReserve = req.external ? R.indep : 0;
    const target = Math.max(0, budget.limits.page - budget.used.page - pdfReserve - indepReserve);
    stage("extracting", "Reading website content...", `${Math.min(target, merged.length)} of ${found} discovered pages selected`);
    const pick = merged.slice(0, target);
    for (let i = 0; i < pick.length; i += 3) {
      if (cancelled()) throw new AwraError("CANCELLED", "cancelled");
      if (store.all().reduce((n, s) => n + s.text.length, 0) >= 110_000) break;
      const batch = await Promise.all(pick.slice(i, i + 3).map((u) => tryPage(u, "site_discovery")));
      for (const r of batch) if (r) store.add(r.source);
      stage("extracting", "Reading website content...", `${budget.pagesRetrieved} pages analysed`);
    }

    if (pdfReserve) {
      const docs = [...new Map(docsSeen.filter((d) => d.relevance > 0).map((d) => [d.url, d])).values()]
        .sort((a, b) => b.relevance - a.relevance)
        .slice(0, pdfReserve);
      for (const d of docs) {
        if (cancelled()) throw new AwraError("CANCELLED", "cancelled");
        try {
          store.add(await (deps.fetchPdf ? deps.fetchPdf(d) : extractPdf(d, budget, domains[0])));
        } catch (e) {
          if (isAwraError(e) && e.code === "CANCELLED") throw e;
          if (isAwraError(e) && e.code === "BUDGET_EXHAUSTED") break;
          failures.push({ url: d.url, code: isAwraError(e) ? e.code : "EXTRACTION_FAILED" });
          warn(`Could not extract PDF ${hostOf(d.url)} (${isAwraError(e) ? e.code : "error"})`, "source_noncritical");
        }
      }
    }

    // ---- External search (evidence-gap driven + deterministic entity relevance filtering) ----
    if (req.external) {
      stage("searching", "Cross-checking available sources...");
      let totalRejected = 0;
      for (let qi = 0; qi < plan.searchQueries.length; qi++) {
        if (cancelled()) throw new AwraError("CANCELLED", "cancelled");
        if (!budget.canUse("search")) break;
        if (!hasRemainingSearchGaps(store.all(), domains, qi)) break;
        const q = plan.searchQueries[qi];
        try {
          const r = await webSearch("custom", domains[0], budget, {
            custom: q,
            fetchImpl: deps.fetchImpl,
            extraDomains: domains.slice(1),
            entityTerms: primaryEntity.terms,
          });
          totalRejected += r.rejectedCount;
          r.warnings.forEach((w) => warn(w, "provider_recoverable", "Continuing research with available sources..."));
          for (const x of r.results) store.add(snippetSource(x, domains[0]));
          stage("searching", "Cross-checking available sources...", `${store.all().length} sources collected`);
        } catch (e) {
          if (!isAwraError(e)) throw e;
          if (e.code === "CANCELLED") throw e;
          if (e.code === "BUDGET_EXHAUSTED") break;
          warn(
            e.code === "MISSING_API_KEY" ? "External search skipped: no search provider configured" : `Search failed (${e.code})`,
            "provider_recoverable",
            "Continuing research with available sources...",
          );
          if (e.code === "MISSING_API_KEY") break;
        }
      }
      if (totalRejected > 0) {
        warn(`Filtered out ${totalRejected} off-topic search result(s) unrelated to ${primaryEntity.name}`, "source_noncritical");
      }

      // Read the most relevant independent results in full (counted against remaining page budget).
      const indep = store
        .all()
        .filter(
          (s) =>
            s.completeness === "search_snippet_only" &&
            !domains.some((d) => s.domain === d || s.domain.endsWith("." + d)),
        )
        .slice(0, Math.max(indepReserve, budget.limits.page - budget.used.page));
      for (const s of indep) {
        if (cancelled()) throw new AwraError("CANCELLED", "cancelled");
        if (!budget.canUse("page")) break;
        const r = await tryPage(s.url, "web_search");
        if (r) {
          store.drop(s.id);
          store.add({ ...r.source, publishedDate: r.source.publishedDate ?? s.publishedDate });
        }
      }
    } else {
      stage("searching", "Using official website sources", "External web search disabled");
    }

    if (cancelled()) throw new AwraError("CANCELLED", "cancelled");

    // ---- Evidence ----
    stage("processing", "Organising collected evidence...");
    const sources = store.all();
    if (!sources.length) {
      return fail("WEBSITE_INACCESSIBLE", `No sources could be collected. ${failures.map((f) => f.code).join(", ")}`);
    }
    const sz = SIZES[req.depth];
    const passages = buildEvidence(sources, plan, req.question, sz.chars, sz.per);
    const conflicts = detectConflicts(sources);

    // ---- AI Analysis (preserves collected evidence across all fallbacks) ----
    stage("analysing", "Analysing research findings...", `${passages.length} evidence passages across ${sources.length} sources`);
    const synth = await executeAiSynthesis({
      plan,
      req,
      sources,
      passages,
      conflicts,
      domains,
      budget,
      fetchImpl: deps.fetchImpl,
      warn,
    });
    aiAttempts = synth.aiAttempts;

    stage("generating", "Preparing your report...");
    const report = assembleReport({
      req,
      plan,
      sources,
      passages,
      domains,
      ai: synth.ai,
      conflicts,
      usage: usage(aiAttempts),
      warnings: budget.warnings,
      failures,
      partialReason: synth.partialReason,
      lastError: synth.lastError,
      truncatedOutput: synth.truncatedOutput,
      batchedCalls: synth.batchedCalls,
    });
    emit({ type: "report", report });
    const st = report.status === "partial" ? "partial" : "completed";
    stage(st, st === "partial" ? "Completed with partial results" : "Completed");
    return { status: st, report };
  } catch (e) {
    if (isAwraError(e) && e.code === "CANCELLED") {
      const reason = timedOut
        ? "Server execution time limit reached before full completion"
        : "Research cancelled before completion";
      const sources = store.all();
      let report: Report | undefined;
      if (sources.length && plan) {
        report = assembleReport({
          req,
          plan,
          sources,
          passages: buildEvidence(sources, plan, req.question, 12_000, 5),
          domains,
          ai: null,
          conflicts: detectConflicts(sources),
          usage: usage(aiAttempts),
          warnings: budget.warnings,
          failures,
          partialReason: reason,
        });
      }
      if (report) emit({ type: "report", report });
      stage(timedOut ? "partial" : "cancelled", timedOut ? "Time limit reached — partial results returned" : "Research cancelled");
      return { status: timedOut && report ? "partial" : "cancelled", report };
    }
    return fail(isAwraError(e) ? e.code : "EXTRACTION_FAILED", isAwraError(e) ? e.message : "Unexpected research error");
  } finally {
    if (deadline) clearTimeout(deadline);
    signal?.removeEventListener("abort", onAbort);
  }
}

// ============================================================================
// Retry AI Analysis on Existing Collected Evidence (0 Page Fetches, 0 Searches)
// ============================================================================

export const RetryAnalysisSchema = z.object({
  report: ReportSchema,
  reportLength: z.enum(["concise", "standard", "detailed", "comprehensive", "custom"]).optional(),
  customLength: z.string().trim().max(60).optional(),
});

/**
 * Resumes AI synthesis from a saved partial/evidence-only Report WITHOUT repeating
 * website crawling, page extraction, or external search requests.
 * Preserves `report.id`, `sources`, research settings, and cumulative page/search counters.
 */
export async function retryReportAnalysis(
  raw: unknown,
  emit: (e: ProgressEvent) => void,
  signal?: AbortSignal,
  deps: Pick<Deps, "fetchImpl" | "maxDurationMs"> = {},
): Promise<Outcome> {
  const parsed = RetryAnalysisSchema.safeParse(raw);
  if (!parsed.success) {
    const msg = "Invalid partial report payload: " + parsed.error.issues.slice(0, 2).map((i) => i.message).join("; ");
    emit({ type: "error", error: { code: "INVALID_REQUEST", message: msg } });
    return { status: "failed", error: { code: "INVALID_REQUEST", message: msg } };
  }
  if (!hasConfiguredAiProvider()) {
    const msg = "No approved free-tier AI provider is configured (GEMINI_API_KEY, GROQ_API_KEY, or OPENROUTER_API_KEY).";
    emit({ type: "error", error: { code: "MISSING_API_KEY", message: msg } });
    return { status: "failed", error: { code: "MISSING_API_KEY", message: msg } };
  }

  const prev = parsed.data.report;
  const depth = prev.depth;

  // Enforce ZERO page/search/PDF requests structurally via hard 0 limits on the retry budget
  const budget = new Budget(depth);
  budget.limits.page = 0;
  budget.limits.search = 0;
  budget.limits.pdf = 0;
  budget.limits.firecrawl = 0;
  budget.limits.externalExtract = 0;
  budget.limits.ai = BUDGETS[depth].aiAttempts;

  const onAbort = () => budget.cancel();
  signal?.addEventListener("abort", onAbort, { once: true });
  let deadline: ReturnType<typeof setTimeout> | undefined;
  if (deps.maxDurationMs && deps.maxDurationMs > 0) {
    deadline = setTimeout(() => budget.cancel(), deps.maxDurationMs);
  }

  const counters = (): Counters => ({
    pagesDiscovered: prev.sources.length,
    pagesAttempted: prev.usage.used.page ?? 0,
    pagesRetrieved: prev.usage.pagesRetrieved,
    sources: prev.sources.length,
    used: {
      page: prev.usage.used.page ?? 0,
      search: prev.usage.used.search ?? 0,
      ai: budget.used.ai,
    },
    limits: {
      page: prev.usage.limits.page ?? BUDGETS[depth].pages,
      search: prev.usage.limits.search ?? BUDGETS[depth].searches,
      ai: budget.limits.ai,
    },
  });
  const stage = (s: Stage, label: string, detail?: string) => emit({ type: "stage", stage: s, label, detail, counters: counters() });
  const warn = (m: string, category: WarningCategory = "source_noncritical", userMessage?: string) => {
    if (!budget.warnings.includes(m)) budget.warnings.push(m);
    emit({ type: "warning", message: m, category, userMessage });
  };

  try {
    stage("processing", "Restoring collected evidence", `${prev.sources.length} saved sources · 0 new page/search requests`);

    const req: ResearchRequest = prev.retryContext?.request
      ? {
          ...prev.retryContext.request,
          reportLength: parsed.data.reportLength ?? prev.reportLength ?? prev.retryContext.request.reportLength ?? "standard",
          customLength: parsed.data.customLength ?? prev.customLength ?? prev.retryContext.request.customLength ?? "",
        }
      : RequestSchema.parse({
          url: prev.websites[0] ?? "https://example.com",
          extraUrls: prev.websites.slice(1, 3),
          mode: prev.mode,
          depth: prev.depth,
          citation: prev.citationStyle,
          reportLength: parsed.data.reportLength ?? prev.reportLength ?? "standard",
          customLength: parsed.data.customLength ?? prev.customLength ?? "",
        });

    const domains = prev.retryContext?.domains?.length
      ? prev.retryContext.domains
      : prev.websites.map((u) => hostOf(u));
    const plan = buildPlan({ ...req, url: prev.websites[0] ?? req.url, extraUrls: prev.websites.slice(1, 3) });
    plan.sites = prev.websites;

    // Reconstruct ResearchSource[] from saved report sources + claim excerpts (zero network calls)
    const reconstructedSources: ResearchSource[] = prev.sources.map((s) => {
      const claimExcerpts = prev.claims
        .flatMap((c) => c.excerpts.filter((e) => e.sourceId === s.id).map((e) => e.text));
      const allExcerpts = [...new Set([...s.excerpts, ...claimExcerpts])];
      return {
        id: s.id,
        title: s.title,
        url: s.url,
        canonicalUrl: s.canonicalUrl,
        domain: s.domain,
        type: s.type as SourceType,
        origin: (["user_provided", "site_discovery", "web_search", "pdf_link"].includes(s.origin)
          ? s.origin
          : "site_discovery") as ResearchSource["origin"],
        publishedDate: s.publishedDate,
        accessDate: s.accessDate,
        text: allExcerpts.join("\n"),
        excerpts: [],
        extractionMethod: (["fetch_cheerio", "jina_reader", "firecrawl", "pdf_text", "search_snippet"].includes(s.extractionMethod)
          ? s.extractionMethod
          : "fetch_cheerio") as ExtractionMethod,
        extractionStatus: s.completeness === "full_page" ? "ok" : "partial",
        completeness: s.completeness as Completeness,
      };
    });

    if (!reconstructedSources.length) {
      const msg = "Saved report contains no collected sources to analyse.";
      emit({ type: "error", error: { code: "EXTRACTION_FAILED", message: msg } });
      return { status: "failed", error: { code: "EXTRACTION_FAILED", message: msg } };
    }

    const sz = SIZES[depth];
    const passages: Passage[] = prev.retryContext?.passages?.length
      ? prev.retryContext.passages
      : buildEvidence(reconstructedSources, plan, req.question, sz.chars, sz.per);

    // Fallback if reconstructed sources had short excerpts (<22 chars) so passages are never empty
    if (!passages.length) {
      let idx = 1;
      for (const s of reconstructedSources) {
        for (const line of s.text.split("\n").map((l) => l.trim()).filter(Boolean)) {
          passages.push({ id: `e${idx++}`, sourceId: s.id, text: line.slice(0, 520), kind: "text", score: 2 });
        }
      }
    }

    const conflicts = prev.conflicts.length ? prev.conflicts : detectConflicts(reconstructedSources);
    stage(
      "analysing",
      "Retrying AI analysis on saved evidence",
      `${passages.length} passages across ${reconstructedSources.length} sources · budget up to ${budget.limits.ai} AI attempts`,
    );

    const synth = await executeAiSynthesis({
      plan,
      req,
      sources: reconstructedSources,
      passages,
      conflicts,
      domains,
      budget,
      fetchImpl: deps.fetchImpl,
      warn,
    });

    const combinedUsage: Report["usage"] = {
      limits: {
        ...prev.usage.limits,
        ai: budget.limits.ai,
      },
      used: {
        ...prev.usage.used,
        ai: budget.used.ai,
      },
      pagesRetrieved: prev.usage.pagesRetrieved,
      estInputTokens: prev.usage.estInputTokens + budget.estInputTokens,
      reportedTokens: prev.usage.reportedTokens + budget.reportedUsage.total,
      aiAttempts: [...prev.usage.aiAttempts, ...synth.aiAttempts],
    };

    stage("generating", "Assembling report");
    const report = assembleReport({
      req,
      plan,
      sources: reconstructedSources,
      passages,
      domains,
      ai: synth.ai,
      conflicts,
      usage: combinedUsage,
      warnings: budget.warnings,
      failures: prev.retryContext?.failures ?? [],
      partialReason: synth.partialReason,
      lastError: synth.lastError,
      preserveId: prev.id, // Preserve exact report ID
      truncatedOutput: synth.truncatedOutput,
      batchedCalls: synth.batchedCalls,
    });
    emit({ type: "report", report });
    const st = report.status === "partial" ? "partial" : "completed";
    stage(st, st === "partial" ? "Retry ended with partial results" : "AI analysis completed");
    return { status: st, report };
  } finally {
    if (deadline) clearTimeout(deadline);
    signal?.removeEventListener("abort", onAbort);
  }
}
