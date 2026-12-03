import { buildPlan, extraSites, hostOf } from "../modes.ts";
import { RequestSchema, type Counters, type Plan, type ProgressEvent, type Report, type ResearchRequest, type Stage } from "../schema.ts";
import { generate } from "./ai.ts";
import { Budget } from "./budget.ts";
import { discoverPages, type Discovery } from "./discover.ts";
import { providerStatuses } from "./env.ts";
import { AwraError, isAwraError } from "./errors.ts";
import { buildEvidence } from "./evidence.ts";
import { discoverDocuments, extractPage, extractPdf, pageToSource, type ExtractedPage, type PublicDocument } from "./extract.ts";
import { assembleReport, buildUserMessage, parseAiReport, SYSTEM_PROMPT, type AiReportT } from "./report.ts";
import { parsePublicUrl } from "./security.ts";
import { snippetSource, SourceStore, type ResearchSource } from "./source.ts";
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
export type Outcome = { status: "completed" | "partial" | "failed" | "cancelled"; report?: Report; error?: { code: string; message: string } };

const DISC = { website_summary: "general", company_profile: "company", product_pricing: "product", competitor: "competitor", comparison: "competitor",
  business_model: "company", swot: "general", positioning: "competitor", brand: "company", tech_stack: "general", trust: "company", custom: "general" } as const;
const SIZES = { quick: { chars: 12_000, per: 4, out: 3000 }, standard: { chars: 20_000, per: 6, out: 4500 }, deep: { chars: 32_000, per: 8, out: 7000 } } as const;
const RESERVE = { quick: { pdf: 0, indep: 0 }, standard: { pdf: 1, indep: 1 }, deep: { pdf: 2, indep: 2 } } as const;
const AI_IDS = ["groq", "gemini", "openrouter"];
const withScheme = (u: string) => (/^https?:\/\//i.test(u.trim()) ? u.trim() : "https://" + u.trim());

export async function runResearch(raw: unknown, emit: (e: ProgressEvent) => void, signal?: AbortSignal, deps: Deps = {}): Promise<Outcome> {
  let budget = new Budget("quick"); let found = 0;
  const store = new SourceStore(); const failures: { url: string; code: string }[] = []; const docsSeen: PublicDocument[] = [];
  const counters = (): Counters => ({ pagesDiscovered: found, pagesAttempted: budget.used.page, pagesRetrieved: budget.pagesRetrieved, sources: store.all().length, used: { ...budget.used }, limits: { ...budget.limits } });
  const stage = (s: Stage, label: string, detail?: string) => emit({ type: "stage", stage: s, label, detail, counters: counters() });
  const warn = (m: string) => { if (!budget.warnings.includes(m)) budget.warnings.push(m); emit({ type: "warning", message: m }); };
  const fail = (code: string, message: string, s: Stage = "failed"): Outcome => { stage(s, message); emit({ type: "error", error: { code, message } }); return { status: s === "cancelled" ? "cancelled" : "failed", error: { code, message } }; };

  stage("understanding", "Understanding request");
  const parsed = RequestSchema.safeParse(raw);
  if (!parsed.success) return fail("INVALID_REQUEST", "Invalid research request: " + parsed.error.issues.slice(0, 3).map((i) => i.path.join(".") + " " + i.message).join("; "));
  const req: ResearchRequest = parsed.data;
  let sites: string[];
  try {
    req.url = withScheme(req.url); req.extraUrls = req.extraUrls.map(withScheme);
    sites = [req.url, ...extraSites(req).map(withScheme)].map((u) => parsePublicUrl(u).toString());
  } catch (e) { return fail(isAwraError(e) ? e.code : "INVALID_URL", isAwraError(e) ? e.message : "Invalid URL"); }
  budget = new Budget(req.depth);
  let timedOut = false;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  const onAbort = () => budget.cancel();
  signal?.addEventListener("abort", onAbort, { once: true });
  if (deps.maxDurationMs && deps.maxDurationMs > 0) {
    deadline = setTimeout(() => { timedOut = true; budget.cancel(); }, deps.maxDurationMs);
  }
  if (!providerStatuses().some((p) => AI_IDS.includes(p.id) && p.configured)) {
    if (deadline) clearTimeout(deadline);
    signal?.removeEventListener("abort", onAbort);
    return fail("MISSING_API_KEY", "No approved free-tier AI provider is configured (GROQ_API_KEY, GEMINI_API_KEY + GEMINI_MODEL, or OPENROUTER_API_KEY). No requests were made.");
  }

  const domains = sites.map((u) => hostOf(u));
  const site = (u: string) => hostOf(u);
  const cancelled = () => budget.signal.aborted;
  let partialReason: string | undefined;
  const usage = (aiAttempts: Report["usage"]["aiAttempts"]): Report["usage"] => ({ limits: { ...budget.limits }, used: { ...budget.used }, pagesRetrieved: budget.pagesRetrieved, estInputTokens: budget.estInputTokens, reportedTokens: budget.reportedUsage.total, aiAttempts });
  let plan!: Plan; let aiAttempts: Report["usage"]["aiAttempts"] = [];

  try {
    stage("planning", "Planning research");
    plan = buildPlan({ ...req, url: sites[0], extraUrls: sites.slice(1) });
    plan.sites = sites;
    const terms = [...plan.topics.slice(0, 3)];
    const getPage = async (u: string) => {
      if (!deps.fetchPage) return extractPage(u, budget, { fetchImpl: deps.fetchImpl });
      budget.consume("page"); const p = await deps.fetchPage(u); budget.pagesRetrieved++; return p;
    };
    const tryPage = async (u: string, origin: ResearchSource["origin"]) => {
      try {
        const p = await getPage(u); const s = pageToSource(p, site(u) === domains[0] ? domains[0] : hostOf(u), origin, terms);
        if (plan.mode === "tech_stack" && p.techHints.length) { s.text += "\nDetected technology indicators in page markup: " + p.techHints.join(", "); }
        if (p.documentLinks.length) docsSeen.push(...discoverDocuments(p, 6));
        return { page: p, source: s };
      } catch (e) {
        if (isAwraError(e) && e.code === "CANCELLED") throw e;
        if (isAwraError(e) && e.code === "BUDGET_EXHAUSTED") return null;
        failures.push({ url: u, code: isAwraError(e) ? e.code : "EXTRACTION_FAILED" }); warn(`Could not read ${hostOf(u)}${new URL(u).pathname} (${isAwraError(e) ? e.code : "error"})`);
        return null;
      }
    };

    // ---- Discover + extract official pages ----
    stage("discovering", "Discovering pages", sites.map(hostOf).join(", "));
    const homes: ExtractedPage[] = [];
    for (const u of sites) { if (cancelled()) throw new AwraError("CANCELLED", "cancelled"); const r = await tryPage(u, "user_provided"); if (r) { homes.push(r.page); store.add(r.source); } }
    const cand: string[][] = [];
    for (const h of homes) {
      try { const d = await (deps.discover ? deps.discover(h) : discoverPages(h, DISC[req.mode], budget, { limit: 20 })); d.warnings.forEach(warn); cand.push(d.candidates.map((c) => c.url)); } catch (e) { if (isAwraError(e) && e.code === "CANCELLED") throw e; }
    }
    const merged: string[] = []; const seenU = new Set(sites);
    for (let i = 0; merged.length < 60 && cand.some((c) => i < c.length); i++) for (const c of cand) if (c[i] && !seenU.has(c[i])) { seenU.add(c[i]); merged.push(c[i]); }
    found = merged.length;
    const R = RESERVE[req.depth];
    const pdfReserve = req.pdf ? Math.min(R.pdf, budget.limits.pdf) : 0; const indepReserve = req.external ? R.indep : 0;
    const target = Math.max(0, budget.limits.page - budget.used.page - pdfReserve - indepReserve);
    stage("extracting", "Extracting content", `${Math.min(target, merged.length)} of ${found} discovered pages selected`);
    const pick = merged.slice(0, target);
    for (let i = 0; i < pick.length; i += 3) {
      if (cancelled()) throw new AwraError("CANCELLED", "cancelled");
      if (store.all().reduce((n, s) => n + s.text.length, 0) >= 90_000) break; // enough official evidence
      const batch = await Promise.all(pick.slice(i, i + 3).map((u) => tryPage(u, "site_discovery")));
      for (const r of batch) if (r) store.add(r.source);
      stage("extracting", "Extracting content", `${budget.pagesRetrieved} retrieved`);
    }
    if (pdfReserve) {
      const docs = [...new Map(docsSeen.filter((d) => d.relevance > 0).map((d) => [d.url, d])).values()].sort((a, b) => b.relevance - a.relevance).slice(0, pdfReserve);
      for (const d of docs) {
        if (cancelled()) throw new AwraError("CANCELLED", "cancelled");
        try { store.add(await (deps.fetchPdf ? deps.fetchPdf(d) : extractPdf(d, budget, domains[0]))); }
        catch (e) { if (isAwraError(e) && e.code === "CANCELLED") throw e; if (isAwraError(e) && e.code === "BUDGET_EXHAUSTED") break; failures.push({ url: d.url, code: isAwraError(e) ? e.code : "EXTRACTION_FAILED" }); }
      }
    }

    // ---- External search ----
    if (req.external) {
      stage("searching", "Searching external sources");
      for (const q of plan.searchQueries) {
        if (cancelled()) throw new AwraError("CANCELLED", "cancelled");
        if (!budget.canUse("search")) break;
        try {
          const r = await webSearch("custom", domains[0], budget, { custom: q, fetchImpl: deps.fetchImpl });
          r.warnings.forEach(warn); for (const x of r.results) store.add(snippetSource(x, domains[0]));
          stage("searching", "Searching external sources", `${store.all().filter((s) => s.completeness === "search_snippet_only").length} snippets`);
        } catch (e) {
          if (!isAwraError(e)) throw e;
          if (e.code === "CANCELLED") throw e;
          if (e.code === "BUDGET_EXHAUSTED") break;
          warn(e.code === "MISSING_API_KEY" ? "External search skipped: no search provider configured" : `Search failed (${e.code})`);
          if (e.code === "MISSING_API_KEY") break;
        }
      }
      // Read the most relevant independent results in full (counted against the page budget).
      const indep = store.all().filter((s) => s.completeness === "search_snippet_only" && !domains.some((d) => s.domain === d || s.domain.endsWith("." + d))).slice(0, indepReserve);
      for (const s of indep) {
        if (cancelled()) throw new AwraError("CANCELLED", "cancelled");
        if (!budget.canUse("page")) break;
        const r = await tryPage(s.url, "web_search");
        if (r) { store.drop(s.id); store.add({ ...r.source, publishedDate: r.source.publishedDate ?? s.publishedDate }); }
      }
    } else stage("searching", "External search disabled", "Official pages only");

    if (cancelled()) throw new AwraError("CANCELLED", "cancelled");
    // ---- Evidence ----
    stage("processing", "Processing evidence");
    const sources = store.all();
    if (!sources.length) return fail("WEBSITE_INACCESSIBLE", `No sources could be collected. ${failures.map((f) => f.code).join(", ")}`);
    const sz = SIZES[req.depth];
    const passages = buildEvidence(sources, plan, req.question, sz.chars, sz.per);
    const conflicts = detectConflicts(sources);

    // ---- Analysis (single combined call; one correction only if budget allows) ----
    stage("analysing", "Analysing and verifying findings", `${passages.length} evidence passages, ${conflicts.length} disagreements flagged`);
    let ai: AiReportT | null = null;
    const msg = (correction: boolean) => buildUserMessage({ plan, req, sources, passages, conflicts, domains, today: new Date().toISOString().slice(0, 10), correction });
    for (const correction of [false, true]) {
      if (cancelled() || !budget.canUse("ai")) break;
      try {
        const r = await generate({ system: SYSTEM_PROMPT, user: msg(correction), json: true, maxOutputTokens: sz.out, timeoutMs: 90_000 }, budget, { fetchImpl: deps.fetchImpl });
        aiAttempts = [...aiAttempts, ...r.attempts]; ai = parseAiReport(r.json);
        if (ai) break; warn("AI output did not match the report schema" + (correction ? "" : "; requesting one correction"));
      } catch (e) {
        if (!isAwraError(e)) throw e;
        if (e.code === "CANCELLED") throw e;
        partialReason = e.code === "BUDGET_EXHAUSTED" ? "AI request budget exhausted" : `AI analysis unavailable (${e.code})`; warn(partialReason);
        break;
      }
    }
    if (!ai && !partialReason) partialReason = "AI output was invalid after correction";
    stage("generating", "Generating report");
    const report = assembleReport({ req, plan, sources, passages, domains, ai, conflicts, usage: usage(aiAttempts), warnings: budget.warnings, failures, partialReason });
    emit({ type: "report", report });
    const st = report.status === "partial" ? "partial" : "completed";
    stage(st, st === "partial" ? "Completed with partial results" : "Completed");
    return { status: st, report };
  } catch (e) {
    if (isAwraError(e) && e.code === "CANCELLED") {
      // Preserve collected evidence as a clearly partial, un-analysed report.
      const reason = timedOut ? "Server execution time limit reached before full completion" : "Research cancelled before completion";
      const sources = store.all(); let report: Report | undefined;
      if (sources.length && plan) report = assembleReport({ req, plan, sources, passages: buildEvidence(sources, plan, req.question, 8000, 4), domains, ai: null, conflicts: detectConflicts(sources), usage: usage(aiAttempts), warnings: budget.warnings, failures, partialReason: reason });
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
