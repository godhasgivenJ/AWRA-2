import { z } from "zod";
import {
  BUDGETS,
  buildObjectiveQuery,
  buildPlan,
  extraSites,
  hostOf,
  resolveEntityInfo,
  resolveReportLengthSpec,
  validatePlanEntityConsistency,
} from "../modes.ts";
import {
  ReportSchema,
  RequestSchema,
  type Counters,
  type EvidenceMatrixEntry,
  type LastAiError,
  type Plan,
  type ProgressEvent,
  type Report,
  type ResearchRequest,
  type Stage,
  type TargetEntity,
  type UrlCoverage,
  type UsageAccounting,
  type WarningCategory,
} from "../schema.ts";
import { ensureAiAvailability, evaluateProviderAvailability, generate, type AiAttempt } from "./ai.ts";
import { Budget } from "./budget.ts";
import { discoverPages, type Discovery } from "./discover.ts";
import { hasConfiguredAiProvider, preferredAiProvider } from "./env.ts";
import { AwraError, isAwraError } from "./errors.ts";
import { assessObjectiveCoverage, buildEvidence, buildEvidenceMatrix, filterRelevantSources, type Passage } from "./evidence.ts";
import { discoverDocuments, extractPage, extractPdf, pageToSource, type ExtractedPage, type PublicDocument } from "./extract.ts";
import {
  assembleReport,
  buildGenerationTelemetry,
  buildUserMessage,
  GEMINI_REPORT_JSON_SCHEMA,
  mergeAiReports,
  parseAiReport,
  SYSTEM_PROMPT,
  type AiReportT,
} from "./report.ts";
import { parsePublicUrl } from "./security.ts";
import { evaluateReportQualityGate } from "./quality-gate.ts";
import {
  canonicalPageEquivalenceKey,
  classifySourceOwnership,
  detectInvalidContent,
  isNonTargetLocaleUrl,
  snippetSource,
  SourceStore,
  type Completeness,
  type ExtractionMethod,
  type ResearchSource,
  type SourceType,
} from "./source.ts";
import { filterRelevantSearchResults, webSearch, type SearchResult } from "./search.ts";
import { detectConflicts } from "./verify.ts";

type Fetch = typeof fetch;
/** Injection points so the pipeline can be validated with local fixtures (no network). */
export type Deps = {
  fetchImpl?: Fetch;
  fetchPage?: (url: string) => Promise<ExtractedPage>;
  discover?: (home: ExtractedPage) => Promise<Discovery>;
  fetchPdf?: (d: PublicDocument) => Promise<ResearchSource>;
  search?: (query: string) => Promise<{ results: SearchResult[]; cached?: boolean; warnings?: string[] }>;
  maxDurationMs?: number;
  /** Controls Step 3 minimal probe when provider health is unknown/stale. Production defaults to "always"; mocked tests default to "auto". */
  availabilityProbe?: "auto" | "always" | "skip";
};
export type Outcome = {
  status: "completed" | "partial" | "failed" | "cancelled";
  report?: Report;
  error?: {
    code: string;
    message: string;
    preCollection?: boolean;
    retryAfterSeconds?: number;
    details?: string[];
  };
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
  brand: "brand",
  tech_stack: "general",
  trust: "company",
  custom: "general",
} as const;

const SIZES = {
  quick: { chars: 16_000, per: 6 },
  standard: { chars: 32_000, per: 8 },
  deep: { chars: 48_000, per: 10 },
} as const;

/** Reserve page slots for high-value search result follow-through (brand guidelines, third-party articles, reviews) and PDFs. */
const RESERVE = {
  quick: { pdf: 0, followUp: 2 },
  standard: { pdf: 1, followUp: 5 },
  deep: { pdf: 2, followUp: 10 },
} as const;

const withScheme = (u: string) => (/^https?:\/\//i.test(u.trim()) ? u.trim() : "https://" + u.trim());

/** Prioritizes unread search-result snippets for full-page retrieval by authority, accessibility, objective-type fit, and diversity. */
function rankSearchFollowThrough(
  snippets: ResearchSource[],
  uncoveredTerms: Set<string>,
  mode: Plan["mode"],
  cap: number,
  opts: {
    failedEquivalenceKeys?: Set<string>;
    hostFailures?: Map<string, { count: number; hardBlocked: boolean }>;
    primaryUnavailable?: boolean;
    targetLanguage?: string;
  } = {},
): ResearchSource[] {
  const failedKeys = opts.failedEquivalenceKeys ?? new Set<string>();
  const hostFailures = opts.hostFailures ?? new Map<string, { count: number; hardBlocked: boolean }>();
  const seenEquiv = new Set<string>();

  const scored = snippets
    .filter((s) => {
      if (
        s.completeness !== "search_snippet_only" ||
        s.ownership === "USER_GENERATED_REPOSITORY" ||
        s.documentPurpose === "sample_or_template_repo" ||
        s.authorityTier === "suspicious"
      ) {
        return false;
      }
      // Never waste retrieval budget on localized duplicates when English is targeted
      if (isNonTargetLocaleUrl(s.url, opts.targetLanguage)) return false;
      // Never retry previously failed equivalent URLs
      const eqKey = canonicalPageEquivalenceKey(s.canonicalUrl || s.url);
      if (failedKeys.has(eqKey)) return false;
      // Never keep hammering a host that already returned 401/403/451/bot-check or failed twice!
      const h = (s.hostingDomain || s.domain).toLowerCase().replace(/^www\./, "");
      const hf = hostFailures.get(h);
      if (hf && (hf.hardBlocked || hf.count >= 2)) return false;
      return true;
    })
    .map((s) => {
      const hay = `${s.url} ${s.title} ${s.text}`.toLowerCase();
      let score = 0;
      if (s.documentPurpose === "brand_guidelines" && mode === "brand") score += 18;
      else if (s.ownership === "OFFICIAL_DOCUMENTATION") score += 14;
      else if (s.ownership === "TARGET_OFFICIAL") score += opts.primaryUnavailable ? 10 : 12;
      else if (s.ownership === "PARENT_COMPANY_OFFICIAL") score += 11;
      else if (s.ownership === "THIRD_PARTY_REPORTING") score += opts.primaryUnavailable ? 13 : 10;
      else if (s.ownership === "THIRD_PARTY_ANALYSIS") score += opts.primaryUnavailable ? 11.5 : 8;
      else if (s.ownership === "CUSTOMER_REVIEW") score += 8.5;
      else if (s.ownership === "PARTNER_OR_VENDOR") score += 4.5;
      else if (s.ownership === "COMMUNITY_CONTENT") score += 2.5;
      else score += 3.5;

      // Authority weighting: strongly prefer primary & high-authority sources over thin SEO aggregators
      if (s.authorityTier === "primary") score += 5;
      else if (s.authorityTier === "high") score += opts.primaryUnavailable ? 6 : 4;
      else if (s.authorityTier === "low") score -= 5;

      // Penalize a host that already had 1 transient failure so accessible hosts run first
      const h = (s.hostingDomain || s.domain).toLowerCase().replace(/^www\./, "");
      if ((hostFailures.get(h)?.count ?? 0) === 1) score -= 7;

      // Objective-type directness bonuses
      if (mode === "brand" && /\b(brand|guidelines?|logos?|visual identity|typography|color|primer)\b/i.test(hay)) {
        score += 5;
      }
      if (mode === "swot" && /\b(strength|weakness|opportunit|threat|competitor|critic|monetiz|ad|traffic|wiki|alternative)\b/i.test(hay)) {
        score += 4.5;
      }
      if (/\b(pricing|plans|tiers)\b/i.test(s.url.toLowerCase()) && (s.ownership === "TARGET_OFFICIAL" || s.ownership === "OFFICIAL_DOCUMENTATION")) {
        score += 5;
      }
      if (/\b(founder|founders|co-founder|history|founded|acquisition|about|press)\b/i.test(hay)) {
        score += 3.5;
      }
      if (/\b(review|reviews|trustpilot|g2|capterra|rating)\b/i.test(hay)) {
        score += 3;
      }

      // Boost sources addressing uncovered objectives
      let gapHits = 0;
      for (const term of uncoveredTerms) {
        if (hay.includes(term)) gapHits++;
      }
      score += Math.min(gapHits, 4) * 2;
      return { s, score };
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score);

  // Enforce canonical URL equivalence + per-domain diversity so one domain never consumes all slots
  const perDomain = new Map<string, number>();
  const picked: ResearchSource[] = [];
  for (const item of scored) {
    if (picked.length >= cap) break;
    const eqKey = canonicalPageEquivalenceKey(item.s.canonicalUrl || item.s.url);
    if (seenEquiv.has(eqKey)) continue;
    const dom = (item.s.hostingDomain || item.s.domain).toLowerCase().replace(/^www\./, "");
    const capForDom =
      !opts.primaryUnavailable &&
      (item.s.ownership === "OFFICIAL_DOCUMENTATION" || item.s.ownership === "TARGET_OFFICIAL")
        ? 2
        : 1;
    const cur = perDomain.get(dom) ?? 0;
    if (cur >= capForDom) continue;
    seenEquiv.add(eqKey);
    perDomain.set(dom, cur + 1);
    picked.push(item.s);
  }
  return picked;
}

/** Shared AI synthesis runner supporting schema validation, provider-aware sizing, and bounded section batching. */
async function executeAiSynthesis(params: {
  plan: Plan;
  req: ResearchRequest;
  sources: ResearchSource[];
  passages: Passage[];
  conflicts: ReturnType<typeof detectConflicts>;
  domains: string[];
  evidenceMatrix?: EvidenceMatrixEntry[];
  budget: Budget;
  fetchImpl?: Fetch;
  isRecovery?: boolean;
  warn: (m: string, category?: WarningCategory, userMessage?: string) => void;
}): Promise<{
  ai: AiReportT | null;
  aiAttempts: Report["usage"]["aiAttempts"];
  partialReason?: string;
  lastError?: LastAiError;
  truncatedOutput: boolean;
  batchedCalls: number;
}> {
  const { plan, req, sources, passages, conflicts, domains, evidenceMatrix, budget, fetchImpl, isRecovery, warn } = params;
  const lengthSpec = resolveReportLengthSpec(req.reportLength, req.customLength);
  const today = new Date().toISOString().slice(0, 10);
  let ai: AiReportT | null = null;
  let aiAttempts: Report["usage"]["aiAttempts"] = [];
  let partialReason: string | undefined;
  let lastError: LastAiError | undefined;
  let truncatedOutput = false;
  let batchedCalls = 0;

  // Decide whether to split sections into 2 bounded batches:
  // - Comprehensive / 3,200w+ targets, OR
  // - When Groq (8,000 TPM compact tier) is currently preferred on a large multi-section / high-evidence job
  const activePreferred = preferredAiProvider();
  const compactBatchRecommended =
    activePreferred?.id === "groq" &&
    plan.sections.length >= 6 &&
    passages.length >= 16 &&
    budget.limits.ai - budget.used.ai >= 2;
  const shouldBatchUpfront =
    (lengthSpec.batchRecommended && plan.sections.length >= 8 && budget.limits.ai - budget.used.ai >= 2 && passages.length >= 10) ||
    compactBatchRecommended;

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
            evidenceMatrix,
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
              evidenceMatrix,
              correction,
              maxInputChars,
              sectionSubset: firstSections,
            }),
          json: true,
          geminiJsonSchema: GEMINI_REPORT_JSON_SCHEMA,
          maxOutputTokens: lengthSpec.maxOutputTokens,
          purpose: isRecovery ? "report_recovery" : "report_synthesis",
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

  // Bounded 2nd batch if:
  // 1) Upfront batching was planned for Comprehensive reports, OR
  // 2) Single-call output hit token truncation with uncovered sections, OR
  // 3) Model returned a structurally valid but incomplete draft omitting >= 2 evidence-backed planned sections (e.g. 1-section collapse!)
  const coveredLower = new Set((ai?.sections ?? []).map((s) => s.heading.toLowerCase().trim()));
  const headingIsCovered = (plannedHeading: string) => {
    const pNorm = plannedHeading.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    const pWords = pNorm.split(" ").filter((w) => w.length >= 4);
    for (const h of coveredLower) {
      const hNorm = h.replace(/[^a-z0-9]+/g, " ").trim();
      if (hNorm === pNorm || hNorm.includes(pNorm) || pNorm.includes(hNorm)) return true;
      const hSet = new Set(hNorm.split(" ").filter((w) => w.length >= 4));
      if (pWords.length >= 2 && pWords.filter((w) => hSet.has(w)).length >= 2) return true;
    }
    return false;
  };
  const supportedSectionNames = new Set(
    (evidenceMatrix ?? []).filter((m) => m.passageIds.length > 0).flatMap((m) => m.sectionMapping),
  );
  const missingPlannedSections = plan.sections.filter((h) => !headingIsCovered(h));
  const mandatoryModeHeadings =
    plan.mode === "swot"
      ? ["Strengths", "Weaknesses", "Opportunities", "Threats", "SWOT Summary Matrix"]
      : [];
  const missingMandatoryModeSections = mandatoryModeHeadings.filter((h) => !headingIsCovered(h));
  const missingBackedSections = missingPlannedSections.filter(
    (h) =>
      supportedSectionNames.size === 0 ||
      [...supportedSectionNames].some(
        (s) =>
          s.toLowerCase() === h.toLowerCase() ||
          s.toLowerCase().includes(h.toLowerCase()) ||
          h.toLowerCase().includes(s.toLowerCase()),
      ),
  );
  const incompleteDraft =
    Boolean(ai) &&
    (missingMandatoryModeSections.length > 0 ||
      (supportedSectionNames.size >= 3 && (ai?.sections.length ?? 0) <= 1) ||
      (missingBackedSections.length >= 1 && sources.length >= 2 && passages.length >= 6));

  const tailSections =
    remainingSections.length > 0
      ? remainingSections
      : ai && truncatedOutput
        ? [...new Set([...missingMandatoryModeSections, ...missingPlannedSections])].slice(0, 8)
        : incompleteDraft
          ? [...new Set([...missingMandatoryModeSections, ...(missingBackedSections.length ? missingBackedSections : missingPlannedSections)])].slice(0, 8)
          : [];

  if (ai && tailSections.length > 0 && !budget.signal.aborted && budget.canUse("ai")) {
    if (incompleteDraft && !truncatedOutput && remainingSections.length === 0) {
      warn(
        `Initial synthesis omitted ${tailSections.length} evidence-backed section(s); recovering missing sections from existing evidence`,
        "provider_recoverable",
        "Completing remaining report sections from collected evidence...",
      );
    }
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
            evidenceMatrix,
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
              evidenceMatrix,
              maxInputChars,
              sectionSubset: tailSections,
              claimRefPrefix: "b_c",
              omitSummaryAndFindings: true,
            }),
          json: true,
          geminiJsonSchema: GEMINI_REPORT_JSON_SCHEMA,
          maxOutputTokens: Math.min(lengthSpec.maxOutputTokens, 9_500),
          purpose: "section_continuation",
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
  const jobStartedAt = Date.now();
  let budget = new Budget("quick");
  let found = 0;
  const store = new SourceStore();
  const failures: { url: string; code: string }[] = [];
  const invalidPages: { url: string; reason: string }[] = [];
  const invalidCanonicalUrls = new Set<string>();
  const failedEquivalenceKeys = new Set<string>();
  const hostFailures = new Map<string, { count: number; hardBlocked: boolean }>();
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
  const fail = (
    code: string,
    message: string,
    s: Stage = "failed",
    extra?: { preCollection?: boolean; retryAfterSeconds?: number; details?: string[] },
  ): Outcome => {
    stage(s, message);
    const errorPayload = { code, message, ...(extra ?? {}) };
    emit({ type: "error", error: errorPayload });
    return { status: s === "cancelled" ? "cancelled" : "failed", error: errorPayload };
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

  let plan!: Plan;
  let aiAttempts: Report["usage"]["aiAttempts"] = [];
  let urlCoverage: UrlCoverage[] = [];

  // ---- Checkpoint 0: Entity Consistency Validation (BEFORE availability probes, crawling, or searches!) ----
  if (req.plan || req.targetSubject) {
    const incomingCheck = validatePlanEntityConsistency(sites, {
      targetSubject: req.plan?.targetSubject || req.targetSubject || undefined,
      objective: req.plan?.objective,
      searchQueries: req.plan?.searchQueries,
    });
    if (!incomingCheck.valid) {
      if (deadline) clearTimeout(deadline);
      signal?.removeEventListener("abort", onAbort);
      return fail(
        "PLAN_ENTITY_MISMATCH",
        `Research plan does not match target URL (${sites[0]}): ${incomingCheck.reasons[0]}`,
        "failed",
        {
          preCollection: true,
          details: incomingCheck.reasons,
        },
      );
    }
  }

  // ---- Checkpoint 1: Pre-Research Fail-Fast Availability Gate (BEFORE any crawl, search, or extraction) ----
  const shouldRunAvailabilityProbe =
    deps.availabilityProbe === "always"
      ? true
      : deps.availabilityProbe === "skip"
        ? false
        : !deps.fetchImpl; // Production/Vercel runs probe when unknown/stale; mocked tests default to local health + cooldown check
  const preCheck = await ensureAiAvailability(budget, {
    fetchImpl: deps.fetchImpl,
    allowProbe: shouldRunAvailabilityProbe,
    dedupKey: `precheck:${sites.join(",")}`,
  });
  if (preCheck.attempts.length) aiAttempts = [...aiAttempts, ...preCheck.attempts];
  if (!preCheck.available) {
    if (deadline) clearTimeout(deadline);
    signal?.removeEventListener("abort", onAbort);
    const retryNote = preCheck.retryAfterSeconds ? ` Try again in ~${preCheck.retryAfterSeconds}s.` : "";
    return fail(
      preCheck.code ?? "PROVIDER_UNAVAILABLE",
      `${preCheck.message ?? "AI providers are currently unavailable."}${retryNote}`,
      "failed",
      {
        preCollection: true,
        retryAfterSeconds: preCheck.retryAfterSeconds,
        details: preCheck.details,
      },
    );
  }

  const domains = sites.map((u) => hostOf(u));
  const cancelled = () => budget.signal.aborted;
  const usage = (attemptsList: Report["usage"]["aiAttempts"], accounting?: UsageAccounting): Report["usage"] => ({
    limits: { ...budget.limits },
    used: { ...budget.used },
    pagesRetrieved: budget.pagesRetrieved,
    estInputTokens: budget.estInputTokens,
    reportedTokens: budget.reportedUsage.total,
    aiAttempts: attemptsList,
    ...(accounting ? { accounting } : {}),
  });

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

    let activeEntities: TargetEntity[] = initialEntities;
    const getPage = async (u: string, allowExternal = true) => {
      if (!deps.fetchPage) return extractPage(u, budget, { fetchImpl: deps.fetchImpl, allowExternal });
      budget.consume("page");
      const p = await deps.fetchPage(u);
      if (!p.cachedReuse) {
        if (p.method === "fetch_cheerio") {
          budget.researchProviders.nativeFetchReads++;
          budget.researchProviders.cheerioExtractions++;
        } else if (p.method === "jina_reader") {
          budget.researchProviders.jinaReaderExtractions++;
          budget.researchProviders.externalExtractionFallbacks++;
        } else if (p.method === "firecrawl") {
          budget.researchProviders.firecrawlExtractions++;
          budget.researchProviders.externalExtractionFallbacks++;
        }
      }
      const validity = p.invalidReason ? { invalid: true, reason: p.invalidReason } : detectInvalidContent({ title: p.title, text: p.text, url: p.url });
      if (validity.invalid) {
        return { ...p, invalidReason: validity.reason };
      }
      if (!p.cachedReuse) budget.pagesRetrieved++;
      else budget.recordCachedPage();
      return p;
    };
    const tryPage = async (
      u: string,
      origin: ResearchSource["origin"],
      ownerSite?: string,
      opts: { allowExternal?: boolean } = {},
    ) => {
      const eqKey = canonicalPageEquivalenceKey(u);
      const uHost = hostOf(u);
      if (failedEquivalenceKeys.has(eqKey)) return null;
      const existingHostFail = hostFailures.get(uHost);
      if (origin !== "user_provided" && existingHostFail && (existingHostFail.hardBlocked || existingHostFail.count >= 2)) {
        return null;
      }
      const cov = ownerSite ? coverageMap.get(ownerSite) : undefined;
      if (cov) cov.pagesAttempted++;
      try {
        const p = await getPage(u, opts.allowExternal ?? true);
        const validity = p.invalidReason
          ? { invalid: true, reason: p.invalidReason }
          : detectInvalidContent({ title: p.title, text: p.text, url: p.url });
        if (validity.invalid) {
          budget.researchProviders.failedPageReads++;
          failedEquivalenceKeys.add(eqKey);
          const curFail = hostFailures.get(uHost) ?? { count: 0, hardBlocked: false };
          hostFailures.set(uHost, { count: curFail.count + 1, hardBlocked: curFail.hardBlocked });
          const reason = validity.reason ?? "Invalid or dead page content";
          const normInv = u.toLowerCase().replace(/\/+$/, "");
          if (!invalidCanonicalUrls.has(normInv)) {
            invalidCanonicalUrls.add(normInv);
            invalidPages.push({ url: u, reason });
          }
          failures.push({ url: u, code: "INVALID_CONTENT" });
          if (cov) cov.accessLimitations.push(`Excluded invalid/dead page ${hostOf(u)}${new URL(u).pathname} (${reason})`);
          warn(`Excluded invalid page ${hostOf(u)}${new URL(u).pathname}: ${reason}`, "source_noncritical");
          return null;
        }
        if (cov) cov.pagesRetrieved++;
        // Classify strictly against the canonical targetEntities — NEVER pass the third-party host as officialDomain!
        const s = pageToSource(p, activeEntities, origin, terms);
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
        const httpStatus = isAwraError(e) ? e.opts.status : undefined;
        const isHardBlocked =
          httpStatus === 401 ||
          httpStatus === 403 ||
          httpStatus === 451 ||
          (isAwraError(e) && /bot check|access denied|not bypassed|forbidden/i.test(e.message));
        failedEquivalenceKeys.add(eqKey);
        const curFail = hostFailures.get(uHost) ?? { count: 0, hardBlocked: false };
        hostFailures.set(uHost, { count: curFail.count + 1, hardBlocked: curFail.hardBlocked || isHardBlocked });
        budget.researchProviders.failedPageReads++;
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

    // Enrich target entities from scraped metadata (profileName, h1, title, org, description, snippet) without ever substituting hosting platforms
    const extraHints: Record<string, { org?: string; title?: string; h1?: string; profileName?: string; description?: string; snippet?: string }> = {};
    for (const u of sites.slice(1)) {
      const h = homesBySite.get(u);
      if (h) extraHints[u] = { org: h.entityOrg, title: h.entityName || h.title, h1: h.h1, profileName: h.profileName, description: h.description, snippet: h.text.slice(0, 600) };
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
            description: primaryHome.description,
            snippet: primaryHome.text.slice(0, 600),
          }
        : undefined,
      extraHints,
    );
    const targetEntities: TargetEntity[] = refreshedPlan.targetEntities ?? initialEntities;
    activeEntities = targetEntities;
    plan.targetEntities = targetEntities;
    if (!req.plan?.searchQueries) {
      plan.searchQueries = refreshedPlan.searchQueries;
      plan.plannedQueries = refreshedPlan.plannedQueries;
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

    // Interleave candidates round-robin while deduplicating locale variants and failed equivalence keys
    const merged: { url: string; ownerSite: string }[] = [];
    const seenU = new Set(sites.map(canonicalPageEquivalenceKey));
    for (let i = 0; merged.length < 60 && candBySite.some((c) => i < c.urls.length); i++) {
      for (const c of candBySite) {
        const nextUrl = c.urls[i];
        if (!nextUrl) continue;
        if (isNonTargetLocaleUrl(nextUrl, req.language)) continue;
        const eqKey = canonicalPageEquivalenceKey(nextUrl);
        if (!seenU.has(eqKey) && !failedEquivalenceKeys.has(eqKey)) {
          seenU.add(eqKey);
          merged.push({ url: nextUrl, ownerSite: c.siteUrl });
        }
      }
    }
    found = merged.length;
    const R = RESERVE[req.depth];
    const pdfReserve = req.pdf ? Math.min(R.pdf, budget.limits.pdf) : 0;
    const followUpReserve = req.external ? R.followUp : 0;
    const target = Math.max(0, budget.limits.page - budget.used.page - pdfReserve - followUpReserve);
    stage("extracting", "Reading website content...", `${Math.min(target, merged.length)} of ${found} discovered pages selected`);
    const pick = merged.slice(0, target);
    for (let i = 0; i < pick.length; i += 3) {
      if (cancelled()) throw new AwraError("CANCELLED", "cancelled");
      if (!deps.fetchPage && budget.remainingCollectionMs() < 5_000) break;
      if (store.all().reduce((n, s) => n + s.text.length, 0) >= 130_000) break;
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
          store.add(await (deps.fetchPdf ? deps.fetchPdf(d) : extractPdf(d, budget, targetEntities)));
        } catch (e) {
          if (isAwraError(e) && e.code === "CANCELLED") throw e;
          if (isAwraError(e) && e.code === "BUDGET_EXHAUSTED") break;
          failures.push({ url: d.url, code: isAwraError(e) ? e.code : "EXTRACTION_FAILED" });
          warn(`Could not extract PDF ${hostOf(d.url)} (${isAwraError(e) ? e.code : "error"})`, "source_noncritical");
        }
      }
    }

    // ---- Phase 3: Objective-driven external search, gap-fill, and prioritized full-page follow-through ----
    let searchRejected = 0;
    const executedQueries = new Set<string>();
    const executedQueryTokens: Set<string>[] = [];
    const tokenizeQ = (q: string) =>
      new Set(
        q
          .toLowerCase()
          .replace(/[^a-z0-9\s]/g, " ")
          .split(/\s+/)
          .filter((w) => w.length >= 3 && !["company", "official", "the", "and", "for"].includes(w)),
      );
    const isDuplicateQuery = (q: string) => {
      const qKey = q.toLowerCase().replace(/\s+/g, " ").trim();
      if (executedQueries.has(qKey)) return true;
      const tks = tokenizeQ(qKey);
      return executedQueryTokens.some((prev) => {
        if (!prev.size || !tks.size) return false;
        let inter = 0;
        for (const w of tks) if (prev.has(w)) inter++;
        return inter / Math.min(prev.size, tks.size) >= 0.62;
      });
    };
    const allEntityTerms = [...new Set(targetEntities.flatMap((te) => te.terms))];
    const nonPlatformDomains = targetEntities.filter((te) => !te.isPlatformHosted).map((te) => te.domain);
    const runSearchQuery = async (q: string) => {
      const qKey = q.toLowerCase().replace(/\s+/g, " ").trim();
      if (isDuplicateQuery(qKey)) return 0;
      executedQueries.add(qKey);
      executedQueryTokens.push(tokenizeQ(qKey));

      if (deps.search) {
        const res = await deps.search(q);
        if (res.cached) budget.recordCachedSearch();
        else {
          budget.consume("search");
          if (res.results.some((x) => x.provider === "firecrawl")) budget.researchProviders.firecrawlSearches++;
          else budget.researchProviders.tavilySearches++;
        }
        const filtered = filterRelevantSearchResults(res.results, sites[0], nonPlatformDomains.slice(1), allEntityTerms, targetEntities);
        searchRejected += filtered.rejectedCount;
        (res.warnings ?? []).forEach((w) => warn(w, "provider_recoverable", "Continuing research with available sources..."));
        for (const x of filtered.accepted) store.add(snippetSource(x, targetEntities));
        return filtered.accepted.length;
      }

      const r = await webSearch("custom", sites[0], budget, {
        custom: q,
        fetchImpl: deps.fetchImpl,
        extraDomains: nonPlatformDomains.slice(1),
        entityTerms: allEntityTerms,
        targetEntities,
      });
      searchRejected += r.rejectedCount;
      r.warnings.forEach((w) => warn(w, "provider_recoverable", "Continuing research with available sources..."));
      for (const x of r.results) store.add(snippetSource(x, targetEntities));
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

      // Reserve 1-2 search slots for targeted gap-fill when budget >= 4 so unanswered objectives can always be investigated
      const gapReserve = budget.limits.search >= 4 ? (req.depth === "deep" ? 3 : 1) : 0;
      const initialSearchCap = Math.max(1, budget.limits.search - gapReserve);
      const searchQueue = [...plan.searchQueries];
      if (primaryUnavailable && budget.limits.search >= 3 && !searchQueue.some((q) => /official|overview|documentation/i.test(q))) {
        searchQueue.unshift(`${primaryEntity.queryAnchor} official overview documentation`);
      }

      for (let qi = 0; qi < searchQueue.length && qi < initialSearchCap; qi++) {
        if (cancelled()) throw new AwraError("CANCELLED", "cancelled");
        if (!budget.canUse("search")) break;
        if (!deps.search && budget.remainingCollectionMs() < 4_000 && store.all().length > 0) break;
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

      // Information Gap Detection: evaluate coverage of EVERY objective and investigate high-priority gaps
      const gapAttemptsLimit = req.depth === "deep" ? 3 : req.depth === "standard" ? 2 : 1;
      let gapAttempts = 0;
      while (
        gapAttempts < gapAttemptsLimit &&
        budget.canUse("search") &&
        (deps.search || budget.remainingCollectionMs() > 5_000)
      ) {
        const preFiltered = filterRelevantSources(store.all(), targetEntities, plan).relevant;
        const prePassages = buildEvidence(preFiltered, plan, req.question, SIZES[req.depth].chars, SIZES[req.depth].per);
        const gapCheck = assessObjectiveCoverage(prePassages, plan, preFiltered);
        if (gapCheck.uncoveredObjectives.length === 0) break;

        let ranGap = false;
        for (const gapObj of gapCheck.uncoveredObjectives) {
          const pq = buildObjectiveQuery(gapObj, primaryEntity);
          const qKey = pq.query.toLowerCase().replace(/\s+/g, " ").trim();
          if (executedQueries.has(qKey)) continue;
          try {
            await runSearchQuery(pq.query);
            gapAttempts++;
            ranGap = true;
            stage("searching", "Investigating uncovered objectives...", `${store.all().length} sources collected`);
            break;
          } catch (e) {
            if (isAwraError(e) && e.code === "CANCELLED") throw e;
            ranGap = false;
            break;
          }
        }
        if (!ranGap) break;
      }

      // Run any remaining planned queries if high-priority gaps still exist and search budget permits
      for (const q of searchQueue.slice(initialSearchCap)) {
        if (cancelled() || !budget.canUse("search")) break;
        if (!deps.search && budget.remainingCollectionMs() < 4_500) break;
        const preFiltered = filterRelevantSources(store.all(), targetEntities, plan).relevant;
        const prePassages = buildEvidence(preFiltered, plan, req.question, SIZES[req.depth].chars, SIZES[req.depth].per);
        const gapCheck = assessObjectiveCoverage(prePassages, plan, preFiltered);
        if (gapCheck.coverageRatio >= 0.85 && gapCheck.uncoveredObjectives.every((o) => o.priority === "low")) break;
        try {
          await runSearchQuery(q);
        } catch (e) {
          if (isAwraError(e) && e.code === "CANCELLED") throw e;
          break;
        }
      }

      if (searchRejected > 0) {
        warn(`Filtered out ${searchRejected} off-topic search result(s) unrelated to ${primaryEntity.name}`, "source_noncritical");
      }

      // Prioritized Search-Result Follow-Through:
      // Retrieve high-value search results IN FULL — including official brand guidelines (e.g. brand.github.com),
      // official about/history pages, independent company articles, and distinct customer review pages!
      const preFollowFiltered = filterRelevantSources(store.all(), targetEntities, plan).relevant;
      const preFollowPassages = buildEvidence(preFollowFiltered, plan, req.question, SIZES[req.depth].chars, SIZES[req.depth].per);
      const followGapCheck = assessObjectiveCoverage(preFollowPassages, plan, preFollowFiltered);
      const uncoveredTerms = new Set(
        followGapCheck.uncoveredObjectives
          .flatMap((o) => o.text.toLowerCase().match(/[a-z0-9]{4,}/g) ?? []),
      );

      const followCap = Math.max(0, budget.limits.page - budget.used.page);
      const unreadCandidates = store
        .all()
        .filter((s) => !invalidCanonicalUrls.has(s.canonicalUrl.toLowerCase().replace(/\/+$/, "")) && !invalidCanonicalUrls.has(s.url.toLowerCase().replace(/\/+$/, "")));
      const toFollow = rankSearchFollowThrough(unreadCandidates, uncoveredTerms, plan.mode, followCap, {
        failedEquivalenceKeys,
        hostFailures,
        primaryUnavailable: homes.length === 0,
        targetLanguage: req.language,
      });
      // Drop any snippet whose URL was already confirmed dead/invalid during earlier discovery
      for (const s of store.all()) {
        if (
          s.completeness === "search_snippet_only" &&
          (invalidCanonicalUrls.has(s.canonicalUrl.toLowerCase().replace(/\/+$/, "")) ||
            invalidCanonicalUrls.has(s.url.toLowerCase().replace(/\/+$/, "")))
        ) {
          store.drop(s.id);
        }
      }
      for (let i = 0; i < toFollow.length; i += 2) {
        if (cancelled()) throw new AwraError("CANCELLED", "cancelled");
        if (!budget.canUse("page") || (!deps.fetchPage && budget.remainingCollectionMs() < 5_000)) break;
        const batch = await Promise.all(
          toFollow.slice(i, i + 2).map(async (s) => {
            if (!budget.canUse("page")) return null;
            // Reserve slow external extraction fallbacks (Jina/Firecrawl) strictly for primary & high-authority sources!
            const allowExternal = s.authorityTier === "primary" || s.authorityTier === "high";
            const r = await tryPage(s.url, "web_search", undefined, { allowExternal });
            return r ? { old: s, next: r.source } : { old: s, next: null };
          }),
        );
        for (const item of batch) {
          if (!item) continue;
          if (item.next) {
            store.drop(item.old.id);
            store.add({ ...item.next, publishedDate: item.next.publishedDate ?? item.old.publishedDate });
          } else if (invalidPages.some((inv) => inv.url === item.old.url)) {
            // If full-page read revealed a dead page ("Page gone"), remove its stale snippet from the store too!
            store.drop(item.old.id);
          }
        }
      }
    } else {
      stage("searching", "Using official website sources", "External web search disabled");
    }

    if (cancelled()) throw new AwraError("CANCELLED", "cancelled");

    // ---- Phase 4: Multi-criteria source relevance filter, Evidence Matrix & reconciled accounting ----
    stage("processing", "Organising collected evidence...");
    const allCollected = store.all();
    const filterResult = filterRelevantSources(allCollected, targetEntities, plan);
    const filteredSources = filterResult.relevant;
    const rejectedSources = filterResult.rejected;
    const sources = filteredSources;
    const invalidCount = invalidPages.length + filterResult.invalid.length;
    const offTopicCount = searchRejected + filterResult.offTopic.length;
    const totalRejected = invalidCount + offTopicCount;
    const sourceStats = {
      collected: allCollected.length + searchRejected + invalidPages.length + store.duplicateCount,
      relevant: filteredSources.length,
      rejected: totalRejected,
      invalid: invalidCount,
      offTopic: offTopicCount,
      duplicates: store.duplicateCount,
    };

    // Attribute source counts to per-URL coverage records
    for (const [siteUrl, cov] of coverageMap.entries()) {
      const idx = sites.indexOf(siteUrl);
      const te = targetEntities[idx];
      const matchSource = (s: ResearchSource) => {
        if (s.ownership === "USER_GENERATED_REPOSITORY") return false;
        if (te?.isPlatformHosted) {
          const hay = `${s.title} ${s.url} ${s.text.slice(0, 400)}`.toLowerCase();
          return te.terms.some((t) => hay.includes(t)) || (te.scopedPathPrefix ? s.url.toLowerCase().includes(te.scopedPathPrefix.toLowerCase()) : false);
        }
        const h = hostOf(siteUrl);
        return (
          s.ownership === "TARGET_OFFICIAL" ||
          s.ownership === "OFFICIAL_DOCUMENTATION" ||
          s.domain === h ||
          s.domain.endsWith("." + h) ||
          (te ? te.terms.some((t) => `${s.title} ${s.text.slice(0, 300)}`.toLowerCase().includes(t)) : false)
        );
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
        : "We couldn't retrieve enough valid public information from the submitted website(s).";
      return fail(failCode, friendlyMsg);
    }

    const sz = SIZES[req.depth];
    const passages = buildEvidence(sources, plan, req.question, sz.chars, sz.per);
    const conflicts = detectConflicts(sources);
    const evidenceMatrix = buildEvidenceMatrix(passages, sources, plan, conflicts);
    const coverageAssessment = assessObjectiveCoverage(passages, plan, sources);
    const fullOrPartialReads = sources.filter((s) => s.completeness !== "search_snippet_only").length;
    const allSnippetOnly = sources.length > 0 && fullOrPartialReads === 0;
    if (allSnippetOnly) {
      warn(
        `No full webpages could be retrieved; analysis relies solely on ${sources.length} search-result snippet(s) and is not comprehensive.`,
        "provider_recoverable",
      );
    }
    const coverageStatus: "complete" | "limited" =
      allSnippetOnly ||
      passages.length < 4 ||
      sources.length < 1 ||
      (coverageAssessment.totalCount >= 5 && coverageAssessment.coverageRatio < 0.25)
        ? "limited"
        : "complete";

    // ---- Checkpoint 2: Pre-Synthesis Availability Re-evaluation (ZERO external requests) ----
    // Provider availability can change while pages/searches were being collected; avoid doomed calls & preserve evidence immediately!
    const preSynthAvail = evaluateProviderAvailability();
    let synth: Awaited<ReturnType<typeof executeAiSynthesis>>;
    if (!preSynthAvail.hasConfigured || preSynthAvail.eligibleRoutes.length === 0 || !budget.canUse("ai")) {
      const blockCode = !budget.canUse("ai") ? "BUDGET_EXHAUSTED" : preSynthAvail.primaryBlockingCode;
      const retryPart = preSynthAvail.soonestRetryAfterSeconds ? ` (cooldown ~${preSynthAvail.soonestRetryAfterSeconds}s remaining)` : "";
      const detailSummary = preSynthAvail.blockedReasons.slice(0, 4).join("; ");
      const msg = !budget.canUse("ai")
        ? "Remaining AI request budget exhausted before synthesis; collected sources have been preserved."
        : `All eligible AI providers became unavailable during research collection${retryPart}.${detailSummary ? ` ${detailSummary}` : ""}`;
      warn(msg, "blocking", "AI providers became unavailable during research. Your collected sources have been saved.");
      synth = {
        ai: null,
        aiAttempts: [],
        partialReason: msg,
        lastError: {
          code: blockCode,
          message: msg,
        },
        truncatedOutput: false,
        batchedCalls: 0,
      };
    } else {
      // ---- Phase 5: AI Analysis (fed by the Objective-Based Evidence Matrix) ----
      stage("analysing", "Analysing research findings...", `${passages.length} evidence passages across ${sources.length} relevant sources`);
      synth = await executeAiSynthesis({
        plan,
        req,
        sources,
        passages,
        conflicts,
        domains,
        evidenceMatrix,
        budget,
        fetchImpl: deps.fetchImpl,
        warn,
      });
    }
    aiAttempts = [...aiAttempts, ...synth.aiAttempts];

    const accounting: UsageAccounting = {
      liveSearchAttempts: budget.used.search,
      cachedSearchReuses: budget.cachedSearchReuses,
      pageRetrievalAttempts: budget.used.page,
      cachedPageReuses: budget.cachedPageReuses,
      fullPageRetrievals: sources.filter((s) => s.completeness === "full_page").length,
      partialPageRetrievals: sources.filter((s) => s.completeness === "partial_page").length,
      snippetOnlySources: sources.filter((s) => s.completeness === "search_snippet_only").length,
      invalidSources: invalidCount,
      offTopicSources: offTopicCount,
      duplicateSources: store.duplicateCount,
      sourcesUsedInSynthesis: sources.length,
      aiRequestAttempts: budget.used.ai,
      availabilityChecks: budget.availabilityChecks,
    };

    stage("generating", "Preparing your report...");
    const generationTelemetry = buildGenerationTelemetry({
      attempts: aiAttempts,
      sources,
      totalDurationMs: Date.now() - jobStartedAt,
      recoveryAttempts: 0,
      budget,
    });
    let report = assembleReport({
      req,
      plan,
      sources,
      passages,
      domains,
      ai: synth.ai,
      conflicts,
      usage: usage(aiAttempts, accounting),
      generationTelemetry,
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
      evidenceMatrix,
    });

    // Run internal Report Quality Gate before marking any report complete
    if (synth.ai) {
      const gate = evaluateReportQualityGate({
        report,
        plan,
        sources,
        passages,
        evidenceMatrix,
        truncatedOutput: synth.truncatedOutput,
      });
      const gateFailedMandatory = gate.mandatoryFailures.length > 0;
      const nextPartialReason =
        report.partialReason ??
        (gateFailedMandatory
          ? `Report quality gate flagged incomplete/unverified output: ${gate.mandatoryFailures[0]}`
          : undefined);
      report = ReportSchema.parse({
        ...report,
        sessionId: req.sessionId ?? plan.sessionId,
        qualityGate: gate,
        status: gateFailedMandatory ? "partial" : report.status,
        analysisStatus: gateFailedMandatory ? "partial_analysis" : report.analysisStatus,
        partialReason: nextPartialReason,
        limitations: gateFailedMandatory
          ? [...new Set([...report.limitations, ...gate.mandatoryFailures.map((f) => `Quality gate: ${f}`)])]
          : report.limitations,
      });
    }
    void rejectedSources;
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
        const cancelledTelemetry = buildGenerationTelemetry({
          attempts: aiAttempts,
          sources,
          totalDurationMs: Date.now() - jobStartedAt,
          recoveryAttempts: 0,
          budget,
        });
        report = assembleReport({
          req,
          plan,
          sources,
          passages: buildEvidence(sources, plan, req.question, 12_000, 5),
          domains,
          ai: null,
          conflicts: detectConflicts(sources),
          usage: usage(aiAttempts),
          generationTelemetry: cancelledTelemetry,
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
  const retryStartedAt = Date.now();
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
          question: prev.retryContext.request.question || prev.question || "",
          reportLength: parsed.data.reportLength ?? prev.reportLength ?? prev.retryContext.request.reportLength ?? "standard",
          customLength: parsed.data.customLength ?? prev.customLength ?? prev.retryContext.request.customLength ?? "",
        }
      : RequestSchema.parse({
          url: prev.websites[0] ?? "https://example.com",
          extraUrls: prev.websites.slice(1, 3),
          mode: prev.mode,
          depth: prev.depth,
          question: prev.question ?? "",
          citation: prev.citationStyle,
          reportLength: parsed.data.reportLength ?? prev.reportLength ?? "standard",
          customLength: parsed.data.customLength ?? prev.customLength ?? "",
        });

    const domains = prev.retryContext?.domains?.length
      ? prev.retryContext.domains
      : prev.websites.map((u) => hostOf(u));
    // Preserve the canonical saved research plan (including user-added/edited objectives & sections) when available!
    const fallbackPlan = buildPlan({ ...req, url: prev.websites[0] ?? req.url, extraUrls: prev.websites.slice(1, 3) });
    const plan: Plan = prev.plan
      ? {
          ...fallbackPlan,
          ...prev.plan,
          sites: prev.websites.length ? prev.websites : prev.plan.sites,
          topics: prev.plan.topics?.length ? prev.plan.topics : fallbackPlan.topics,
          sections: prev.plan.sections?.length ? prev.plan.sections : fallbackPlan.sections,
          objectives: prev.plan.objectives?.length ? prev.plan.objectives : fallbackPlan.objectives,
          targetEntities: prev.plan.targetEntities?.length ? prev.plan.targetEntities : fallbackPlan.targetEntities,
          notes: prev.plan.notes || fallbackPlan.notes,
        }
      : { ...fallbackPlan, sites: prev.websites };

    // Reconstruct ResearchSource[] from saved report sources + claim excerpts (zero network calls)
    const retryEntities = plan.targetEntities ?? prev.websites.map((u) => resolveEntityInfo(u));
    const reconstructedSources: ResearchSource[] = prev.sources.map((s) => {
      const claimExcerpts = prev.claims
        .flatMap((c) => c.excerpts.filter((e) => e.sourceId === s.id).map((e) => e.text));
      const allExcerpts = [...new Set([...s.excerpts, ...claimExcerpts])];
      const text = allExcerpts.join("\n");
      const cls = classifySourceOwnership(s.canonicalUrl || s.url, retryEntities, {
        title: s.title,
        snippet: text.slice(0, 400),
      });
      return {
        id: s.id,
        title: s.title,
        url: s.url,
        canonicalUrl: s.canonicalUrl,
        domain: s.domain,
        hostingDomain: s.hostingDomain ?? cls.hostingDomain ?? s.domain,
        publisher: s.publisher ?? cls.publisher,
        contentAuthor: s.contentAuthor ?? cls.contentAuthor,
        ownership: s.ownership ?? cls.ownership,
        documentPurpose: s.documentPurpose ?? cls.documentPurpose,
        authorityTier: s.authorityTier ?? cls.authorityTier,
        authorityNotes: s.authorityNotes ?? cls.authorityNotes,
        provenance: s.provenance ?? cls.provenance,
        relevanceOutcome: s.relevanceOutcome,
        relevanceReason: s.relevanceReason,
        type: s.type as SourceType,
        origin: (["user_provided", "site_discovery", "web_search", "pdf_link"].includes(s.origin)
          ? s.origin
          : "site_discovery") as ResearchSource["origin"],
        publishedDate: s.publishedDate,
        accessDate: s.accessDate,
        text,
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
    const evidenceMatrix = prev.evidenceMatrix?.length
      ? prev.evidenceMatrix
      : buildEvidenceMatrix(passages, reconstructedSources, plan, conflicts);
    stage(
      "analysing",
      "Retrying AI analysis on saved evidence",
      `${passages.length} passages across ${reconstructedSources.length} sources · budget up to ${budget.limits.ai} AI attempts`,
    );

    const retryAvail = evaluateProviderAvailability();
    let synth: Awaited<ReturnType<typeof executeAiSynthesis>>;
    if (!retryAvail.hasConfigured || retryAvail.eligibleRoutes.length === 0) {
      const retryPart = retryAvail.soonestRetryAfterSeconds ? ` (cooldown ~${retryAvail.soonestRetryAfterSeconds}s remaining)` : "";
      const msg = `AI providers are currently unavailable${retryPart}. Your saved sources remain intact.`;
      warn(msg, "blocking", msg);
      synth = {
        ai: null,
        aiAttempts: [],
        partialReason: msg,
        lastError: { code: retryAvail.primaryBlockingCode, message: msg },
        truncatedOutput: false,
        batchedCalls: 0,
      };
    } else {
      synth = await executeAiSynthesis({
        plan,
        req,
        sources: reconstructedSources,
        passages,
        conflicts,
        domains,
        evidenceMatrix,
        budget,
        fetchImpl: deps.fetchImpl,
        isRecovery: true,
        warn,
      });
    }

    const combinedAttempts = [...(prev.generationTelemetry?.attempts ?? prev.usage.aiAttempts), ...synth.aiAttempts];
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
      aiAttempts: combinedAttempts,
      ...(prev.usage.accounting
        ? {
            accounting: {
              ...prev.usage.accounting,
              aiRequestAttempts: prev.usage.accounting.aiRequestAttempts + budget.used.ai,
            },
          }
        : {}),
    };

    const preservedResearchProviders = prev.generationTelemetry?.researchProviders ?? {
      searchProvidersUsed: [],
      extractionProvidersUsed: [],
      tavilySearches: 0,
      firecrawlSearches: 0,
      cachedSearchReuses: prev.usage.accounting?.cachedSearchReuses ?? 0,
      nativeFetchReads: 0,
      cheerioExtractions: 0,
      jinaReaderExtractions: 0,
      firecrawlExtractions: 0,
      cachedWebsiteReads: prev.usage.accounting?.cachedPageReuses ?? 0,
      searchAttempts: prev.usage.used.search ?? 0,
      websiteRetrievalAttempts: prev.usage.used.page ?? 0,
      successfulPageReads: prev.usage.pagesRetrieved,
      failedPageReads: prev.retryContext?.failures?.length ?? 0,
      snippetOnlyEvidence: reconstructedSources.filter((s) => s.completeness === "search_snippet_only").length,
      externalExtractionFallbacks: 0,
    };

    const retryTelemetry = buildGenerationTelemetry({
      attempts: combinedAttempts,
      sources: reconstructedSources,
      totalDurationMs: (prev.generationTelemetry?.totalDurationMs ?? 0) + (Date.now() - retryStartedAt),
      recoveryAttempts: (prev.generationTelemetry?.recoveryAttempts ?? 0) + 1,
      preservedResearchProviders,
    });
    if (retryTelemetry.estimatedInputTokens < combinedUsage.estInputTokens) {
      retryTelemetry.estimatedInputTokens = combinedUsage.estInputTokens;
    }

    stage("generating", "Assembling report");
    let report: Report;
    const prevHadValidProse = prev.sections.length > 0 && prev.analysisStatus !== "evidence_only";
    if (!synth.ai && prevHadValidProse) {
      // Preserve previous valid report content if retry failed, updating only diagnostics, telemetry & usage
      report = ReportSchema.parse({
        ...prev,
        usage: combinedUsage,
        generationTelemetry: retryTelemetry,
        lastError: synth.lastError ?? prev.lastError,
        partialReason: synth.partialReason ?? prev.partialReason,
        warnings: [...new Set([...prev.warnings, ...budget.warnings])],
      });
    } else {
      report = assembleReport({
        req,
        plan,
        sources: reconstructedSources,
        passages,
        domains,
        ai: synth.ai,
        conflicts,
        usage: combinedUsage,
        generationTelemetry: retryTelemetry,
        warnings: budget.warnings,
        failures: prev.retryContext?.failures ?? [],
        partialReason: synth.partialReason,
        lastError: synth.lastError,
        preserveId: prev.id, // Preserve exact report ID
        truncatedOutput: synth.truncatedOutput,
        batchedCalls: synth.batchedCalls,
        urlCoverage: prev.urlCoverage,
        urlRelationship: prev.urlRelationship,
        coverageStatus: prev.coverageStatus,
        sourceStats: prev.sourceStats,
        evidenceMatrix,
      });

      if (synth.ai) {
        const gate = evaluateReportQualityGate({
          report,
          plan,
          sources: reconstructedSources,
          passages,
          evidenceMatrix,
          truncatedOutput: synth.truncatedOutput,
        });
        const gateFailedMandatory = gate.mandatoryFailures.length > 0;
        const nextPartialReason =
          report.partialReason ??
          (gateFailedMandatory
            ? `Report quality gate flagged incomplete/unverified output: ${gate.mandatoryFailures[0]}`
            : undefined);
        report = ReportSchema.parse({
          ...report,
          qualityGate: gate,
          status: gateFailedMandatory ? "partial" : report.status,
          analysisStatus: gateFailedMandatory ? "partial_analysis" : report.analysisStatus,
          partialReason: nextPartialReason,
          limitations: gateFailedMandatory
            ? [...new Set([...report.limitations, ...gate.mandatoryFailures.map((f) => `Quality gate: ${f}`)])]
            : report.limitations,
        });
      }
    }
    emit({ type: "report", report });
    const st = report.status === "partial" ? "partial" : "completed";
    stage(st, st === "partial" ? "Retry ended with partial results" : "AI analysis completed");
    return { status: st, report };
  } finally {
    if (deadline) clearTimeout(deadline);
    signal?.removeEventListener("abort", onAbort);
  }
}
