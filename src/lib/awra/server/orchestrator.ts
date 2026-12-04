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
  type TargetEntity,
  type UrlCoverage,
  type WarningCategory,
} from "../schema.ts";
import { generate, type AiAttempt } from "./ai.ts";
import { Budget } from "./budget.ts";
import { discoverPages, type Discovery } from "./discover.ts";
import { hasConfiguredAiProvider } from "./env.ts";
import { AwraError, isAwraError } from "./errors.ts";
import { assessObjectiveCoverage, buildEvidence, filterRelevantSources, type Passage } from "./evidence.ts";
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
  personal_profile: "general",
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
  budget.setJobDeadline(deps.maxDurationMs);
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
  let urlCoverage: UrlCoverage[] = [];

  try {
    stage("planning", "Preparing research plan...");
    plan = buildPlan({ ...req, url: sites[0], extraUrls: sites.slice(1) });
    plan.sites = sites;
    const relationship = req.urlRelationship ?? plan.urlRelationship ?? (sites.length > 1 ? "combined" : undefined);
    const terms = [...plan.topics.slice(0, 6)];

    // Initialize per-URL transparency coverage records
    const coverageMap = new Map<string, UrlCoverage>();
    const initialEntities = plan.targetEntities ?? sites.map((u) => resolveEntityInfo(u));
    sites.forEach((u, idx) => {
      const te = initialEntities[idx] ?? resolveEntityInfo(u);
      const role: UrlCoverage["role"] =
        sites.length === 1
          ? "primary"
          : relationship === "compare"
            ? "compared"
            : relationship === "primary_references"
              ? idx === 0
                ? "primary"
                : "reference"
              : "combined";
      coverageMap.set(u, {
        url: u,
        role,
        entityName: te.name,
        entityKind: te.kind,
        pagesAttempted: 0,
        pagesRetrieved: 0,
        relevantSources: 0,
        totalSources: 0,
        accessLimitations: [],
      });
    });

    const getPage = async (u: string) => {
      if (!deps.fetchPage) return extractPage(u, budget, { fetchImpl: deps.fetchImpl });
      budget.consume("page");
      const p = await deps.fetchPage(u);
      budget.pagesRetrieved++;
      return p;
    };
    const tryPage = async (u: string, origin: ResearchSource["origin"], ownerSite?: string) => {
      const cov = ownerSite ? coverageMap.get(ownerSite) : undefined;
      if (cov) cov.pagesAttempted++;
      try {
        const p = await getPage(u);
        if (cov) cov.pagesRetrieved++;
        const s = pageToSource(p, site(u) === domains[0] ? domains[0] : hostOf(u), origin, terms);
        if (plan.mode === "tech_stack" && p.techHints.length) {
          s.text += "\nDetected technology indicators in page markup: " + p.techHints.join(", ");
        }
        if (p.documentLinks.length) docsSeen.push(...discoverDocuments(p, 6));
        return { page: p, source: s, ownerSite };
      } catch (e) {
        if (isAwraError(e) && e.code === "CANCELLED") throw e;
        if (isAwraError(e) && e.code === "BUDGET_EXHAUSTED") {
          if (cov) cov.accessLimitations.push("Page budget reached before retrieving this URL");
          return null;
        }
        const code = isAwraError(e) ? e.code : "EXTRACTION_FAILED";
        failures.push({ url: u, code });
        if (cov) cov.accessLimitations.push(`Could not read ${hostOf(u)}${new URL(u).pathname} (${code})`);
        // Category A: non-critical source failure — logged internally & in final report limitations, hidden from primary progress UI
        warn(`Could not read ${hostOf(u)}${new URL(u).pathname} (${code})`, "source_noncritical");
        return null;
      }
    };

    // ---- Phase 1: Initial coverage across ALL submitted URLs first (bounded concurrency = 3) ----
    stage("discovering", "Discovering relevant information...", sites.map(hostOf).join(", "));
    const homesBySite = new Map<string, ExtractedPage>();
    const homes: ExtractedPage[] = [];
    for (let i = 0; i < sites.length; i += 3) {
      if (cancelled()) throw new AwraError("CANCELLED", "cancelled");
      if (i > 0 && budget.remainingCollectionMs() < 3_500) {
        warn("Collection time window reached; continuing with gathered sources", "source_noncritical");
        break;
      }
      const batch = await Promise.all(
        sites.slice(i, i + 3).map((u) => (budget.canUse("page") ? tryPage(u, "user_provided", u) : Promise.resolve(null))),
      );
      for (const r of batch) {
        if (r) {
          homes.push(r.page);
          if (r.ownerSite) homesBySite.set(r.ownerSite, r.page);
          store.add(r.source);
        }
      }
    }

    // Enrich target entities from scraped metadata (profileName, h1, title, org) without ever substituting hosting platforms
    const extraHints: Record<string, { org?: string; title?: string; h1?: string; profileName?: string }> = {};
    for (const u of sites.slice(1)) {
      const h = homesBySite.get(u);
      if (h) extraHints[u] = { org: h.entityOrg, title: h.entityName || h.title, h1: h.h1, profileName: h.profileName };
    }
    const primaryHome = homesBySite.get(sites[0]);
    const refreshedPlan = buildPlan(
      { ...req, url: sites[0], extraUrls: sites.slice(1) },
      primaryHome
        ? {
            org: primaryHome.entityOrg,
            title: primaryHome.entityName || primaryHome.title,
            h1: primaryHome.h1,
            profileName: primaryHome.profileName,
          }
        : undefined,
      extraHints,
    );
    const targetEntities: TargetEntity[] = refreshedPlan.targetEntities ?? initialEntities;
    plan.targetEntities = targetEntities;
    if (!req.plan?.searchQueries) {
      plan.searchQueries = refreshedPlan.searchQueries;
    }
    sites.forEach((u, idx) => {
      const cov = coverageMap.get(u);
      const te = targetEntities[idx];
      if (cov && te) {
        cov.entityName = te.name;
        cov.entityKind = te.kind;
      }
    });
    const primaryEntity = targetEntities[0] ?? resolveEntityInfo(sites[0]);

    // ---- Phase 2: Entity-scoped subpage discovery & fair round-robin extraction across all submitted URLs ----
    const candBySite: { siteUrl: string; urls: string[] }[] = [];
    if ((deps.discover || budget.remainingCollectionMs() > 5_000) && budget.canUse("page")) {
      const discBatches = await Promise.all(
        sites.map(async (u, idx) => {
          const h = homesBySite.get(u);
          if (!h) return { siteUrl: u, urls: [] as string[] };
          const te = targetEntities[idx];
          try {
            const d = await (deps.discover
              ? deps.discover(h)
              : discoverPages(h, DISC[req.mode], budget, {
                  limit: 24,
                  scopedPathPrefix: te?.isPlatformHosted ? te.scopedPathPrefix : undefined,
                }));
            d.warnings.forEach((w) => warn(w, "source_noncritical"));
            return { siteUrl: u, urls: d.candidates.map((c) => c.url) };
          } catch (e) {
            if (isAwraError(e) && e.code === "CANCELLED") throw e;
            return { siteUrl: u, urls: [] as string[] };
          }
        }),
      );
      candBySite.push(...discBatches);
    }

    // Interleave candidates round-robin so no single URL monopolizes the page budget
    const merged: { url: string; ownerSite: string }[] = [];
    const seenU = new Set(sites);
    for (let i = 0; merged.length < 60 && candBySite.some((c) => i < c.urls.length); i++) {
      for (const c of candBySite) {
        const nextUrl = c.urls[i];
        if (nextUrl && !seenU.has(nextUrl)) {
          seenU.add(nextUrl);
          merged.push({ url: nextUrl, ownerSite: c.siteUrl });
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
      if (!deps.fetchPage && budget.remainingCollectionMs() < 5_000) break;
      if (store.all().reduce((n, s) => n + s.text.length, 0) >= 110_000) break;
      const batch = await Promise.all(
        pick.slice(i, i + 3).map((item) => (budget.canUse("page") ? tryPage(item.url, "site_discovery", item.ownerSite) : Promise.resolve(null))),
      );
      for (const r of batch) if (r) store.add(r.source);
      stage("extracting", "Reading website content...", `${budget.pagesRetrieved} pages analysed`);
    }

    if (pdfReserve && budget.remainingCollectionMs() > 6_000) {
      const docs = [...new Map(docsSeen.filter((d) => d.relevance > 0).map((d) => [d.url, d])).values()]
        .sort((a, b) => b.relevance - a.relevance)
        .slice(0, pdfReserve);
      for (const d of docs) {
        if (cancelled()) throw new AwraError("CANCELLED", "cancelled");
        if (budget.remainingCollectionMs() < 5_000) break;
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

    // ---- Phase 3: External search (entity-anchored + fallback when primary website timed out/failed) ----
    let searchRejected = 0;
    const allEntityTerms = [...new Set(targetEntities.flatMap((te) => te.terms))];
    const nonPlatformDomains = targetEntities.filter((te) => !te.isPlatformHosted).map((te) => te.domain);
    const runSearchQuery = async (q: string) => {
      const r = await webSearch("custom", sites[0], budget, {
        custom: q,
        fetchImpl: deps.fetchImpl,
        extraDomains: nonPlatformDomains.slice(1),
        entityTerms: allEntityTerms,
        targetEntities,
      });
      searchRejected += r.rejectedCount;
      r.warnings.forEach((w) => warn(w, "provider_recoverable", "Continuing research with available sources..."));
      for (const x of r.results) store.add(snippetSource(x, nonPlatformDomains[0] ?? domains[0]));
      return r.results.length;
    };

    if (req.external) {
      stage("searching", "Cross-checking available sources...");
      const primaryUnavailable = homes.length === 0;
      if (primaryUnavailable) {
        warn(
          "Primary website could not be extracted directly; continuing with relevant public sources",
          "provider_recoverable",
          "Primary site was unavailable — searching alternative public sources...",
        );
      }

      // Run initial entity-anchored queries (always run when primary site was unavailable or evidence gaps exist)
      const searchQueue = [...plan.searchQueries];
      if (primaryUnavailable && !searchQueue.some((q) => /official|overview|documentation/i.test(q))) {
        searchQueue.unshift(`${primaryEntity.queryAnchor} official overview documentation`);
      }

      for (let qi = 0; qi < searchQueue.length; qi++) {
        if (cancelled()) throw new AwraError("CANCELLED", "cancelled");
        if (!budget.canUse("search")) break;
        if (budget.remainingCollectionMs() < 4_000 && store.all().length > 0) break;
        if (!primaryUnavailable && !hasRemainingSearchGaps(store.all(), nonPlatformDomains, qi)) break;
        try {
          await runSearchQuery(searchQueue[qi]);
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

      // Objective gap assessment: if search budget & time remain and major objectives lack evidence, run 1 targeted gap query
      if (budget.canUse("search") && budget.remainingCollectionMs() > 6_000 && store.all().length > 0) {
        const preFiltered = filterRelevantSources(store.all(), targetEntities).relevant;
        const prePassages = buildEvidence(preFiltered, plan, req.question, SIZES[req.depth].chars, SIZES[req.depth].per);
        const gapCheck = assessObjectiveCoverage(prePassages, plan);
        if (gapCheck.coverageRatio < 0.55 && gapCheck.uncoveredTopics.length > 0) {
          const gapFocus = gapCheck.uncoveredTopics[0].replace(/^[^:]+:\s*/, "").slice(0, 70);
          try {
            await runSearchQuery(`${primaryEntity.queryAnchor} ${gapFocus}`);
          } catch (e) {
            if (isAwraError(e) && e.code === "CANCELLED") throw e;
          }
        }
      }

      if (searchRejected > 0) {
        warn(`Filtered out ${searchRejected} off-topic search result(s) unrelated to ${primaryEntity.name}`, "source_noncritical");
      }

      // Read the most relevant independent/alternative public results in full (bounded concurrency = 2, respecting remaining budget & time)
      const indepCap = Math.max(indepReserve, budget.limits.page - budget.used.page);
      const indep = store
        .all()
        .filter(
          (s) =>
            s.completeness === "search_snippet_only" &&
            !nonPlatformDomains.some((d) => s.domain === d || s.domain.endsWith("." + d)),
        )
        .slice(0, indepCap);
      for (let i = 0; i < indep.length; i += 2) {
        if (cancelled()) throw new AwraError("CANCELLED", "cancelled");
        if (!budget.canUse("page") || budget.remainingCollectionMs() < 5_000) break;
        const batch = await Promise.all(
          indep.slice(i, i + 2).map(async (s) => {
            if (!budget.canUse("page")) return null;
            const r = await tryPage(s.url, "web_search");
            return r ? { old: s, next: r.source } : null;
          }),
        );
        for (const item of batch) {
          if (item) {
            store.drop(item.old.id);
            store.add({ ...item.next, publishedDate: item.next.publishedDate ?? item.old.publishedDate });
          }
        }
      }
    } else {
      stage("searching", "Using official website sources", "External web search disabled");
    }

    if (cancelled()) throw new AwraError("CANCELLED", "cancelled");

    // ---- Phase 4: Source relevance filtering & evidence organization ----
    stage("processing", "Organising collected evidence...");
    const allCollected = store.all();
    const { relevant: filteredSources, rejected: rejectedSources } = filterRelevantSources(allCollected, targetEntities);
    const sources = filteredSources.length > 0 ? filteredSources : allCollected;
    const totalRejected = searchRejected + rejectedSources.length;
    const sourceStats = {
      collected: allCollected.length + searchRejected,
      relevant: filteredSources.length,
      rejected: totalRejected,
    };

    // Attribute source counts to per-URL coverage records
    for (const [siteUrl, cov] of coverageMap.entries()) {
      const idx = sites.indexOf(siteUrl);
      const te = targetEntities[idx];
      const matchSource = (s: ResearchSource) => {
        if (te?.isPlatformHosted) {
          const hay = `${s.title} ${s.url} ${s.text.slice(0, 400)}`.toLowerCase();
          return te.terms.some((t) => hay.includes(t)) || (te.scopedPathPrefix ? s.url.toLowerCase().includes(te.scopedPathPrefix.toLowerCase()) : false);
        }
        const h = hostOf(siteUrl);
        return s.domain === h || s.domain.endsWith("." + h) || (te ? te.terms.some((t) => `${s.title} ${s.text.slice(0, 300)}`.toLowerCase().includes(t)) : false);
      };
      cov.totalSources = allCollected.filter(matchSource).length;
      cov.relevantSources = filteredSources.filter(matchSource).length;
    }
    urlCoverage = [...coverageMap.values()];

    if (!sources.length) {
      const hadTimeout = failures.some((f) => f.code === "TIMEOUT");
      const failCode = hadTimeout ? "TIMEOUT" : "WEBSITE_INACCESSIBLE";
      const friendlyMsg = hadTimeout
        ? "We couldn't retrieve enough information within the research time limit."
        : "We couldn't retrieve enough public information from the submitted website(s).";
      return fail(failCode, friendlyMsg);
    }

    const sz = SIZES[req.depth];
    const passages = buildEvidence(sources, plan, req.question, sz.chars, sz.per);
    const coverageAssessment = assessObjectiveCoverage(passages, plan);
    const coverageStatus: "complete" | "limited" =
      passages.length < 4 || sources.length < 1 || (coverageAssessment.totalCount >= 5 && coverageAssessment.coverageRatio < 0.25)
        ? "limited"
        : "complete";
    const conflicts = detectConflicts(sources);

    // ---- Phase 5: AI Analysis (preserves collected evidence across all fallbacks) ----
    stage("analysing", "Analysing research findings...", `${passages.length} evidence passages across ${sources.length} relevant sources`);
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
      urlCoverage,
      urlRelationship: relationship,
      coverageStatus,
      sourceStats,
    });
    emit({ type: "report", report });
    const st = report.status === "partial" ? "partial" : "completed";
    stage(st, st === "partial" ? "Completed with partial results" : "Completed");
    return { status: st, report };
  } catch (e) {
    if (isAwraError(e) && e.code === "CANCELLED") {
      const reason = timedOut
        ? "Research time limit reached before full completion — collected evidence has been preserved."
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
          urlCoverage: urlCoverage.length ? urlCoverage : undefined,
          urlRelationship: plan.urlRelationship,
        });
      }
      if (report) emit({ type: "report", report });
      stage(timedOut ? "partial" : "cancelled", timedOut ? "Time limit reached — partial results returned" : "Research cancelled");
      if (timedOut && !report) {
        return fail("TIMEOUT", "We couldn't retrieve enough information within the research time limit.");
      }
      return { status: timedOut && report ? "partial" : "cancelled", report };
    }
    const errCode = isAwraError(e) ? e.code : "EXTRACTION_FAILED";
    const errMsg =
      errCode === "TIMEOUT"
        ? "We couldn't retrieve enough information within the research time limit."
        : isAwraError(e)
          ? e.message
          : "An unexpected error prevented the research from completing.";
    return fail(errCode, errMsg);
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
  budget.setJobDeadline(deps.maxDurationMs);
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
      urlCoverage: prev.urlCoverage,
      urlRelationship: prev.urlRelationship,
      sourceStats: prev.sourceStats,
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
