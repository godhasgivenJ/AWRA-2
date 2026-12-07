import assert from "node:assert/strict";
import path from "node:path";
import { extractText as extractPdfText } from "unpdf";
import { generatePdfBlob } from "../src/lib/awra/pdf-document.tsx";
import {
  buildResearchContextKey,
  buildTargetKey,
  clearAllPlanCaches,
  createResearchSessionId,
  loadPlanForContext,
  loadResearchDraft,
  normalizeTargetUrl,
  saveResearchDraft,
  saveSessionPlanDraft,
} from "../src/lib/awra/draft.ts";
import {
  defaultStyle,
  inlineCaveatsForClaims,
  materialUncertaintyNotes,
  resolveReportAppearance,
  styleWithAppearance,
  toMarkdown,
} from "../src/lib/awra/doc.ts";
import {
  buildTocEntries,
  defaultExportOptions,
  exportHtml,
  exportJson,
  exportMarkdown,
  parseImportedJson,
} from "../src/lib/awra/export.ts";
import {
  BUDGETS,
  buildPlan,
  detectAmbiguousObjectives,
  inferEntityType,
  questionsForObjective,
  resolveEntityInfo,
  validatePlanEntityConsistency,
} from "../src/lib/awra/modes.ts";
import { ReportSchema, RequestSchema, type Report } from "../src/lib/awra/schema.ts";
import { DEFAULT_REPORT_APPEARANCE, DEFAULT_SETTINGS, loadSettings, saveSettings } from "../src/lib/awra/settings.ts";
import { ensureAiAvailability, evaluateProviderAvailability, generate, recoverJsonFromModelText } from "../src/lib/awra/server/ai.ts";
import { Budget } from "../src/lib/awra/server/budget.ts";
import { caches, providerHealth, tokenWindow } from "../src/lib/awra/server/cache.ts";
import { discoverPages } from "../src/lib/awra/server/discover.ts";
import { preferredAiProvider, providerStatuses } from "../src/lib/awra/server/env.ts";
import { buildEvidence, buildEvidenceMatrix, filterRelevantSources } from "../src/lib/awra/server/evidence.ts";
import { extractHtml, type ExtractedPage } from "../src/lib/awra/server/extract.ts";
import { retryReportAnalysis, runResearch } from "../src/lib/awra/server/orchestrator.ts";
import { evaluateReportQualityGate } from "../src/lib/awra/server/quality-gate.ts";
import { buildUserMessage } from "../src/lib/awra/server/report.ts";
import { scoreSearchResultRelevance, webSearch, type SearchResult } from "../src/lib/awra/server/search.ts";
import {
  assessSourceAuthority,
  canonicalPageEquivalenceKey,
  classifySourceOwnership,
  detectInvalidContent,
  isNonTargetLocaleUrl,
  normalizeUrl,
  SourceStore,
  type ResearchSource,
} from "../src/lib/awra/server/source.ts";
import { detectConflicts } from "../src/lib/awra/server/verify.ts";

let passedTests = 0;
let failedTests = 0;
const results: { name: string; ok: boolean; detail: string }[] = [];

async function test(name: string, fn: () => Promise<string | void> | string | void) {
  try {
    const detail = (await fn()) ?? "passed";
    passedTests++;
    results.push({ name, ok: true, detail });
    console.log(`PASS | ${name} — ${detail}`);
  } catch (err) {
    failedTests++;
    const msg = err instanceof Error ? err.message : String(err);
    results.push({ name, ok: false, detail: msg });
    console.error(`FAIL | ${name} — ${msg}`);
  }
}

function mkPage(url: string, title: string, text: string, links: { url: string; text: string }[] = []): ExtractedPage {
  return {
    url,
    canonicalUrl: url,
    title,
    meta: {},
    text,
    headings: [{ level: 1, text: title }],
    paragraphs: text.split("\n").filter((l) => l.length > 20),
    lists: [],
    tables: [],
    internalLinks: links,
    externalLinks: [],
    documentLinks: [],
    pricing: [],
    techHints: [],
    method: "fetch_cheerio",
    fetchedAt: "2026-12-07T00:00:00.000Z",
    truncated: false,
  };
}

function mkSearch(url: string, title: string, snippet: string): SearchResult {
  return {
    url,
    title,
    domain: new URL(url).hostname.replace(/^www\./, ""),
    snippet,
    accessDate: "2026-12-07T00:00:00.000Z",
    provider: "tavily",
    contentKind: "search_snippet",
    fullPageRead: false,
  };
}

function geminiJsonRes(obj: unknown, finishReason = "STOP") {
  return new Response(
    JSON.stringify({
      candidates: [{ content: { parts: [{ text: JSON.stringify(obj) }] }, finishReason }],
      usageMetadata: { promptTokenCount: 500, candidatesTokenCount: 350, totalTokenCount: 850 },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

function openaiJsonRes(obj: unknown, finishReason = "stop") {
  return new Response(
    JSON.stringify({
      choices: [{ message: { content: JSON.stringify(obj) }, finish_reason: finishReason }],
      usage: { prompt_tokens: 420, completion_tokens: 300, total_tokens: 720 },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

async function withMockEnv<T>(envPatch: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
  const prev: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(envPatch)) {
    prev[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  caches.availability.clear();
  caches.schemaCompat.clear();
  providerHealth.clear();
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    caches.availability.clear();
    caches.schemaCompat.clear();
    providerHealth.clear();
  }
}

async function main() {
  // =========================================================================
  // SECTION 4: OBJECTIVE PRESERVATION & PLAN MUTATIONS
  // =========================================================================
  await test("S4: Plan mutations (add, multi-add, edit, remove, custom section, reorder)", () => {
    const base = buildPlan({ url: "https://github.com/", mode: "brand", depth: "standard", reportLength: "standard" });
    const baseCount = base.topics.length;
    assert.equal(baseCount, 10);

    // 1. Add single Founders objective
    const addedOne = buildPlan({
      url: "https://github.com/",
      mode: "brand",
      depth: "standard",
      plan: { addedObjectives: ["Research the company's founders."], scopeAction: "add_objective" },
    });
    assert.equal(addedOne.topics.length, baseCount + 1);
    assert.ok(addedOne.topics.some((t) => /Brand Identity/i.test(t)));
    assert.ok(addedOne.topics.some((t) => /founders/i.test(t)));
    assert.ok(addedOne.searchQueries.some((q) => /founder/i.test(q)));

    // 2. Add multiple objectives
    const addedMulti = buildPlan({
      url: "https://github.com/",
      mode: "brand",
      depth: "standard",
      plan: {
        addedObjectives: ["Research the company's founders.", "Analyze developer conference brand activations."],
        scopeAction: "add_objective",
      },
    });
    assert.equal(addedMulti.topics.length, baseCount + 2);

    // 3. Edit an existing objective (preserving stable ID)
    const editedObjs = (base.objectives ?? []).map((o, i) =>
      i === 0 ? { ...o, text: "Brand Identity & Parent Architecture: Analyze Microsoft relationship", source: "user_edited" as const } : o,
    );
    const edited = buildPlan({
      url: "https://github.com/",
      mode: "brand",
      depth: "standard",
      plan: { objectives: editedObjs, scopeAction: "edit_objective" },
    });
    assert.equal(edited.topics.length, baseCount);
    assert.equal(edited.objectives?.[0]?.id, base.objectives?.[0]?.id);
    assert.equal(edited.objectives?.[0]?.source, "user_edited");

    // 4. Remove exactly one objective
    const targetRemoveId = base.objectives![1].id;
    const removedOne = buildPlan({
      url: "https://github.com/",
      mode: "brand",
      depth: "standard",
      plan: { removedObjectiveIds: [targetRemoveId], scopeAction: "merge" },
    });
    assert.equal(removedOne.topics.length, baseCount - 1);
    assert.ok(removedOne.objectives?.find((o) => o.id === targetRemoveId)?.removed === true);

    // 5. Add custom section without removing existing sections
    const addedSec = buildPlan({
      url: "https://github.com/",
      mode: "brand",
      depth: "standard",
      plan: { addedSections: ["Founder Legacy and Culture"], scopeAction: "add_section" },
    });
    assert.equal(addedSec.sections.length, base.sections.length + 1);
    assert.equal(addedSec.sections[addedSec.sections.length - 1], "Founder Legacy and Culture");

    // 6. Reorder expected report sections
    const reorderedList = [...base.sections].reverse();
    const reordered = buildPlan({
      url: "https://github.com/",
      mode: "brand",
      depth: "standard",
      plan: { sections: reorderedList, scopeAction: "merge" },
    });
    assert.deepEqual(reordered.sections, reorderedList);

    // 7. Full RequestSchema roundtrip
    const parsed = RequestSchema.parse({
      url: "https://github.com/",
      mode: "brand",
      depth: "standard",
      plan: {
        objective: addedOne.objective,
        targetSubject: addedOne.targetSubject,
        topics: addedOne.topics,
        objectives: addedOne.objectives,
        sections: addedOne.sections,
        searchQueries: addedOne.searchQueries,
        scopeAction: "merge",
      },
    });
    assert.equal(parsed.plan?.objectives?.length, addedOne.objectives?.length);
    return `all 7 plan mutation/serialization scenarios verified (${baseCount} -> ${addedOne.topics.length} objectives)`;
  });

  // =========================================================================
  // SECTION 5: SOURCE OWNERSHIP CLASSIFICATION ACROSS PLATFORMS
  // =========================================================================
  await test("S5: Source ownership across GitHub, LinkedIn, Medium, Reddit, YouTube, Notion, Marketplaces, Agency", () => {
    const gh = [resolveEntityInfo("https://github.com/")];
    assert.equal(classifySourceOwnership("https://github.com/about", gh).ownership, "TARGET_OFFICIAL");
    assert.equal(classifySourceOwnership("https://brand.github.com/", gh).ownership, "OFFICIAL_DOCUMENTATION");
    assert.equal(classifySourceOwnership("https://github.com/random-user/random-repo", gh).ownership, "USER_GENERATED_REPOSITORY");
    assert.equal(classifySourceOwnership("https://www.reuters.com/technology/github-story/", gh).ownership, "THIRD_PARTY_REPORTING");
    assert.equal(classifySourceOwnership("https://www.trustpilot.com/review/github.com", gh).ownership, "CUSTOMER_REVIEW");
    assert.equal(classifySourceOwnership("https://www.pentagram.com/work/github", gh).ownership, "PARTNER_OR_VENDOR");
    assert.equal(classifySourceOwnership("https://news.microsoft.com/2018/06/04/microsoft-acquires-github/", gh).ownership, "PARENT_COMPANY_OFFICIAL");
    assert.equal(classifySourceOwnership("https://linkedin.com/company/github/", gh).ownership, "TARGET_OFFICIAL");
    assert.equal(classifySourceOwnership("https://linkedin.com/in/some-blogger/", gh).ownership, "COMMUNITY_CONTENT");
    assert.equal(classifySourceOwnership("https://medium.com/@designer/github-rebrand-notes", gh).ownership, "COMMUNITY_CONTENT");
    assert.equal(classifySourceOwnership("https://medium.com/@designer/github-rebrand-notes", gh).contentAuthor, "@designer");
    assert.equal(classifySourceOwnership("https://reddit.com/r/programming/comments/abc/github", gh).ownership, "COMMUNITY_CONTENT");
    assert.equal(classifySourceOwnership("https://youtube.com/@techreview/videos", gh).ownership, "COMMUNITY_CONTENT");
    assert.equal(classifySourceOwnership("https://team.notion.site/github-notes", gh).ownership, "COMMUNITY_CONTENT");
    assert.equal(classifySourceOwnership("https://amazon.com/dp/B000123456", gh).ownership, "PARTNER_OR_VENDOR");
    assert.equal(detectInvalidContent({ title: "Page gone", text: "Page gone", url: "https://example.com/x" }).invalid, true);
    assert.equal(detectInvalidContent({ title: "Sign in to continue", text: "Please sign in to view this content.", url: "https://example.com/auth" }).invalid, true);
    return "17 ownership & dead/auth-wall rules verified";
  });

  // =========================================================================
  // SECTION 6 & 7: SEARCH INTELLIGENCE, CACHED SEARCH ACCOUNTING & PRIORITY
  // =========================================================================
  await test("S6/S7: Search intelligence, cached search reuse accounting, and discovery diversity priority", async () => {
    const ghHome = mkPage(
      "https://github.com/",
      "GitHub",
      "GitHub developer platform",
      [
        { url: "https://github.com/customer-stories/acme1", text: "Acme 1" },
        { url: "https://github.com/customer-stories/acme2", text: "Acme 2" },
        { url: "https://github.com/customer-stories/acme3", text: "Acme 3" },
        { url: "https://github.com/customer-stories/acme4", text: "Acme 4" },
        { url: "https://github.com/randomuser/unrelated-repo", text: "Trending repo" },
        { url: "https://github.com/about", text: "About GitHub" },
        { url: "https://github.com/logos", text: "Brand Logos & Guidelines" },
      ],
    );
    const b1 = new Budget("standard");
    const disc = await discoverPages(ghHome, "brand", b1, { limit: 6 });
    const urls = disc.candidates.map((c) => c.url);
    assert.ok(!urls.some((u) => u.includes("randomuser/unrelated-repo")), "Discovery must exclude arbitrary user repos");
    assert.ok(urls[0].includes("/logos") || urls[0].includes("/about"), `Brand/About must outrank case studies, got ${urls[0]}`);
    const csCount = urls.slice(0, 4).filter((u) => u.includes("/customer-stories/")).length;
    assert.ok(csCount <= 2, `Case studies must not monopolize top slots (got ${csCount})`);

    // Cached search accounting: 1st call live, 2nd call cached (0 live search increment, cachedSearchReuses = 1)
    await withMockEnv({ TAVILY_API_KEY: "mock-tavily" }, async () => {
      caches.search.clear();
      const b2 = new Budget("standard");
      const mockTavily: typeof fetch = async () =>
        new Response(
          JSON.stringify({
            results: [
              { title: "GitHub Brand Guide", url: "https://brand.github.com/", content: "Official GitHub brand guidelines for Invertocat logo." },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      const r1 = await webSearch("custom", "https://github.com/", b2, {
        custom: '"GitHub" official brand guidelines cache-test',
        fetchImpl: mockTavily,
      });
      assert.equal(r1.cached, false);
      assert.equal(b2.used.search, 1);
      assert.equal(b2.cachedSearchReuses, 0);

      const r2 = await webSearch("custom", "https://github.com/", b2, {
        custom: '"GitHub" official brand guidelines cache-test',
        fetchImpl: async () => {
          throw new Error("Should not hit network on cache hit");
        },
      });
      assert.equal(r2.cached, true);
      assert.equal(b2.used.search, 1, "Cached reuse must NOT increment live search counter");
      assert.equal(b2.cachedSearchReuses, 1, "Cached reuse must increment cachedSearchReuses");
    });
    return "brand/about priority verified, user repo excluded, cached search reuse distinguished from live searches";
  });

  // =========================================================================
  // SECTION 9 & 15: PROVIDER ROUTING, COMPACTION, FAULT INJECTION & COMPATIBILITY
  // =========================================================================
  await test("S9/S15: Provider fault injection (overload, timeout, 429, 404, bad JSON, Groq/OpenRouter fallback & compatibility)", async () => {
    const plan = buildPlan({
      url: "https://github.com/",
      mode: "brand",
      depth: "standard",
      plan: { addedObjectives: ["Founders of GitHub"], scopeAction: "add_objective" },
    });
    const fakeSources = [
      {
        id: "src_1", title: "GitHub", url: "https://github.com/", canonicalUrl: "https://github.com/",
        domain: "github.com", hostingDomain: "github.com", publisher: "GitHub", ownership: "TARGET_OFFICIAL" as const,
        provenance: "confirmed_github_company_page", type: "official_website" as const, origin: "user_provided" as const,
        accessDate: "2026-12-07T00:00:00Z", text: "GitHub platform overview for 100 million developers.",
        excerpts: [], extractionMethod: "fetch_cheerio" as const, extractionStatus: "ok" as const, completeness: "full_page" as const,
      },
      {
        id: "src_2", title: "Founders", url: "https://techcrunch.com/github", canonicalUrl: "https://techcrunch.com/github",
        domain: "techcrunch.com", hostingDomain: "techcrunch.com", publisher: "TechCrunch", ownership: "THIRD_PARTY_REPORTING" as const,
        provenance: "independent_reporting", type: "news_article" as const, origin: "web_search" as const,
        accessDate: "2026-12-07T00:00:00Z", text: "GitHub was founded in 2008 by Tom Preston-Werner, Chris Wanstrath, PJ Hyett, and Scott Chacon.",
        excerpts: [], extractionMethod: "fetch_cheerio" as const, extractionStatus: "ok" as const, completeness: "full_page" as const,
      },
    ];
    const passages = buildEvidence(fakeSources, plan, "", 20_000, 6);
    const matrix = buildEvidenceMatrix(passages, fakeSources, plan, []);

    // Verify Groq prompt compaction stays well under 13,500 chars while keeping Founders evidence
    const groqPrompt = buildUserMessage({
      plan,
      req: RequestSchema.parse({ url: "https://github.com/", mode: "brand", depth: "standard" }),
      sources: fakeSources,
      passages,
      conflicts: [],
      domains: ["github.com"],
      today: "2026-12-07",
      evidenceMatrix: matrix,
      maxInputChars: 13_500,
    });
    assert.ok(groqPrompt.length <= 13_800, `Groq prompt should respect budget, got ${groqPrompt.length}`);
    assert.ok(groqPrompt.includes("Tom Preston-Werner"), "Groq compaction must preserve Founders evidence");

    // Fault simulation 1: Gemini 503 overload -> Gemini 3.8 Flash-Lite skipped -> Gemini 3.5 429 -> Groq succeeds with compatible OpenAI params
    const calledUrls: string[] = [];
    const capturedBodies: Record<string, Record<string, unknown>> = {};
    await withMockEnv(
      { GEMINI_API_KEY: "mock-gem", GROQ_API_KEY: "mock-groq", OPENROUTER_API_KEY: "mock-or" },
      async () => {
        const b = new Budget("standard");
        const r = await generate(
          {
            system: "sys",
            user: "usr",
            json: true,
            geminiJsonSchema: { type: "object", properties: { ok: { type: "boolean" } } },
            maxOutputTokens: 3000,
          },
          b,
          {
            fetchImpl: async (input, init) => {
              const u = String(input);
              calledUrls.push(u);
              capturedBodies[u] = JSON.parse(String(init?.body ?? "{}"));
              if (u.includes("gemini-3.8-flash-lite")) throw new Error("Unconfirmed gemini-3.8-flash-lite must NEVER be called!");
              if (u.includes("gemini-3.8-flash:")) {
                return new Response(JSON.stringify({ error: { code: 503, status: "UNAVAILABLE", message: "MODEL_OVERLOADED high demand" } }), { status: 503 });
              }
              if (u.includes("gemini-3.5-flash-lite:")) {
                return new Response(JSON.stringify({ error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "rate limited" } }), { status: 429, headers: { "retry-after": "30" } });
              }
              if (u.includes("api.groq.com")) {
                return openaiJsonRes({ ok: true });
              }
              throw new Error(`Unexpected URL: ${u}`);
            },
          },
        );
        assert.equal(r.provider, "groq");
        assert.equal(b.used.ai, 3, "Failed Gemini attempts + Groq success must all count toward budget");
        const gemBody = capturedBodies[calledUrls[0]] as { generationConfig?: Record<string, unknown> };
        const groqBody = capturedBodies[calledUrls[2]];
        assert.ok(gemBody.generationConfig?.responseJsonSchema, "Gemini uses responseJsonSchema");
        assert.equal(groqBody.responseJsonSchema, undefined, "Groq must NOT receive Gemini responseJsonSchema");
        assert.ok(groqBody.max_completion_tokens, "Groq uses max_completion_tokens");
      },
    );

    // Fault simulation 2: Gemini provider-wide 503 SERVICE_UNAVAILABLE bypasses sibling Gemini + Groq invalid JSON -> OpenRouter fallback succeeds
    await withMockEnv(
      { GEMINI_API_KEY: "mock-gem", GROQ_API_KEY: "mock-groq", OPENROUTER_API_KEY: "mock-or" },
      async () => {
        const b = new Budget("standard");
        const urls2: string[] = [];
        const r = await generate(
          { system: "sys", user: "usr", json: true, maxOutputTokens: 2000 },
          b,
          {
            fetchImpl: async (input, init) => {
              const u = String(input);
              urls2.push(u);
              if (u.includes("gemini-3.8-flash:")) {
                return new Response(JSON.stringify({ error: { code: 503, status: "SERVICE_UNAVAILABLE", message: "backend error service unavailable" } }), { status: 503 });
              }
              if (u.includes("gemini-3.5-flash-lite")) {
                throw new Error("Provider-wide Gemini outage must skip sibling Gemini models!");
              }
              if (u.includes("api.groq.com")) {
                return new Response(JSON.stringify({ choices: [{ message: { content: "{broken json" }, finish_reason: "length" }] }), { status: 200 });
              }
              if (u.includes("openrouter.ai")) {
                const payload = JSON.parse(String(init?.body ?? "{}"));
                assert.equal(payload.model, "openrouter/free");
                assert.ok(payload.max_tokens);
                assert.equal(payload.responseJsonSchema, undefined);
                return openaiJsonRes({ ok: true });
              }
              throw new Error(`Unexpected URL: ${u}`);
            },
          },
        );
        assert.equal(r.provider, "openrouter");
        assert.ok(!urls2.some((u) => u.includes("gemini-3.5-flash-lite")), "Sibling Gemini bypassed during provider outage");
      },
    );

    // Fault simulation 3: Invalid model 404 + unsupported schema + empty response handled cleanly
    await withMockEnv(
      { GEMINI_API_KEY: "mock-gem", GROQ_API_KEY: "mock-groq", OPENROUTER_API_KEY: "mock-or" },
      async () => {
        const b = new Budget("standard");
        const r = await generate(
          { system: "sys", user: "usr", json: true, geminiJsonSchema: { type: "object" } },
          b,
          {
            fetchImpl: async (input) => {
              const u = String(input);
              if (u.includes("gemini-3.8-flash:")) return new Response(JSON.stringify({ error: { code: 404, status: "NOT_FOUND", message: "model not found" } }), { status: 404 });
              if (u.includes("gemini-3.5-flash-lite:")) return new Response(JSON.stringify({ error: { code: 400, message: "Invalid JSON payload received. Unknown name responseJsonSchema" } }), { status: 400 });
              if (u.includes("api.groq.com")) return new Response(JSON.stringify({ choices: [{ message: { content: "" }, finish_reason: "stop" }] }), { status: 200 });
              if (u.includes("openrouter.ai")) return openaiJsonRes({ ok: true });
              throw new Error(`Unexpected URL: ${u}`);
            },
          },
        );
        assert.equal(r.provider, "openrouter");
        assert.equal(b.used.ai, 4);
      },
    );

    return "Groq compaction, Gemini/Groq/OpenRouter compatibility, overload/429/404/schema/bad-JSON/empty fallbacks all verified";
  });

  // =========================================================================
  // SECTION 11, 12, 17: QUALITY GATE + INCOMPLETE 1-SECTION RECOVERY
  // =========================================================================
  await test("S11/S12/S17: Incomplete 1-section draft triggers automatic recovery (0 re-scrapes) & mandatory gate blocks bad reports", async () => {
    let aiCallCount = 0;
    let fetchPageCount = 0;

    const ghPages: Record<string, ExtractedPage> = {
      "https://github.com/": mkPage(
        "https://github.com/",
        "GitHub Developer Platform",
        "GitHub serves 100 million developers with GitHub Actions, GitHub Copilot, and Free, Team ($4/user/month), and Enterprise ($21/user/month) plans. Its brand voice is pragmatic, technical, and developer-first.",
      ),
      "https://brand.github.com/": mkPage(
        "https://brand.github.com/",
        "GitHub Brand Guidelines",
        "GitHub brand guidelines define the Invertocat logo, Octocat mascot, Mona Sans typography, Hubot Sans, and dark monochrome palette (#0d1117). GitHub uses a master-brand naming strategy across Copilot, Actions, and Codespaces.",
      ),
      "https://techcrunch.com/github-founders": mkPage(
        "https://techcrunch.com/github-founders",
        "GitHub Founders and Acquisition History",
        "GitHub was founded in February 2008 by Tom Preston-Werner, Chris Wanstrath, PJ Hyett, and Scott Chacon. Microsoft acquired GitHub in June 2018 for $7.5 billion while preserving GitHub's independent brand.",
      ),
      "https://www.trustpilot.com/review/github.com": mkPage(
        "https://www.trustpilot.com/review/github.com",
        "GitHub Customer Reviews on Trustpilot",
        "Across 2,400 Trustpilot reviews (2.1/5 aggregate rating), developers praise GitHub's repository reliability while frequently criticizing automated account suspension and slow billing support. Self-selected review platforms skew toward users with support issues.",
      ),
    };

    const runScenario = async (maxAiBudget: "quick" | "standard", allowContinuation: boolean) => {
      aiCallCount = 0;
      fetchPageCount = 0;
      return withMockEnv({ GEMINI_API_KEY: "mock-gem" }, () =>
        runResearch(
          {
            url: "https://github.com/",
            mode: "brand",
            depth: maxAiBudget,
            reportLength: "standard",
            external: true,
            pdf: false,
            plan: {
              addedObjectives: ["Identify the founders and explain the company's founding history and major ownership changes."],
              scopeAction: "add_objective",
            },
          },
          () => {},
          undefined,
          {
            fetchPage: async (u) => {
              fetchPageCount++;
              const hit = ghPages[u] ?? ghPages[u.split("?")[0]];
              if (!hit) throw new Error(`Missing fixture ${u}`);
              return hit;
            },
            discover: async () => ({ candidates: [], robotsChecked: true, sitemapsChecked: 0, warnings: [] }),
            search: async (q) => ({
              results: /founder|history/i.test(q)
                ? [mkSearch("https://techcrunch.com/github-founders", "GitHub Founders and History", "Founded in 2008 by Tom Preston-Werner, Chris Wanstrath, PJ Hyett, and Scott Chacon.")]
                : [
                    mkSearch("https://brand.github.com/", "GitHub Brand Guidelines", "Invertocat logo, Octocat mascot, Mona Sans typography."),
                    mkSearch("https://www.trustpilot.com/review/github.com", "GitHub Reviews Trustpilot", "Trustpilot customer reviews of GitHub."),
                  ],
            }),
            fetchImpl: async () => {
              aiCallCount++;
              // 1st call simulates the exact regression: structurally valid JSON with ONLY 1 short section (~90 words)!
              if (aiCallCount === 1) {
                return geminiJsonRes({
                  title: "GitHub Brand Analysis",
                  executiveSummary: { text: "GitHub was founded in 2008 and acquired by Microsoft in 2018.", claimRefs: ["c1"] },
                  keyFindings: [{ text: "GitHub was founded in 2008 by four co-founders.", claimRefs: ["c1"] }],
                  sections: [
                    {
                      heading: "Brand History and Evolution",
                      blocks: [{ type: "paragraph", text: "GitHub was founded in February 2008 by Tom Preston-Werner, Chris Wanstrath, PJ Hyett, and Scott Chacon and acquired by Microsoft in June 2018 for $7.5 billion.", claimRefs: ["c1"] }],
                    },
                  ],
                  claims: [{ ref: "c1", text: "GitHub was founded in February 2008 by Tom Preston-Werner, Chris Wanstrath, PJ Hyett, and Scott Chacon and acquired by Microsoft in June 2018 for $7.5 billion.", evidenceIds: ["e1", "e2", "e3", "e4", "e5", "e6"], kind: "fact", conflict: false }],
                  missingInformation: [],
                  conflicts: [],
                });
              }
              if (!allowContinuation) {
                return new Response(JSON.stringify({ error: { code: 503, status: "SERVICE_UNAVAILABLE", message: "outage" } }), { status: 503 });
              }
              // 2nd call recovers all remaining evidence-backed sections from existing evidence!
              return geminiJsonRes({
                title: "GitHub Brand Analysis",
                executiveSummary: { text: "", claimRefs: [] },
                keyFindings: [],
                sections: [
                  {
                    heading: "Brand Overview and Identity Architecture",
                    blocks: [{ type: "paragraph", text: "GitHub uses a master-brand naming strategy spanning GitHub Actions, GitHub Copilot, and GitHub Codespaces, serving over 100 million developers globally while maintaining distinct identity under Microsoft.", claimRefs: ["b_c1"] }],
                  },
                  {
                    heading: "Visual Identity and Design Language",
                    blocks: [{ type: "paragraph", text: "GitHub's official brand guidelines standardize the Invertocat logo, Octocat mascot, Mona Sans and Hubot Sans typefaces, and monochrome dark graphite (#0d1117) visual system.", claimRefs: ["b_c2"] }],
                  },
                  {
                    heading: "Brand Voice, Tone, and Messaging Hierarchy",
                    blocks: [{ type: "paragraph", text: "Official pages adopt a pragmatic, technical, developer-first tone emphasizing collaborative software delivery rather than corporate jargon.", claimRefs: ["b_c1"] }],
                  },
                  {
                    heading: "Market Positioning and Core Value Proposition",
                    blocks: [{ type: "paragraph", text: "GitHub positions itself as the collaborative developer platform combining source hosting, CI/CD automation via Actions, and AI coding via Copilot across Free, Team ($4/user/month), and Enterprise ($21/user/month) tiers.", claimRefs: ["b_c1"] }],
                  },
                  {
                    heading: "Target Audiences and Persona Alignment",
                    blocks: [{ type: "paragraph", text: "Offerings segment individual open-source developers on the Free tier, engineering teams on the $4/user/month Team plan, and large organizations on the $21/user/month Enterprise tier.", claimRefs: ["b_c1"] }],
                  },
                  {
                    heading: "Brand Personality and Narrative Themes",
                    blocks: [{ type: "paragraph", text: "GitHub projects a pragmatic, collaborative, and developer-first brand personality anchored by the Octocat mascot and open-source community themes across its official brand guide.", claimRefs: ["b_c1", "b_c2"] }],
                  },
                  {
                    heading: "Product Ecosystem and Tier Naming Strategy",
                    blocks: [{ type: "paragraph", text: "Sub-products follow consistent GitHub-prefixed descriptive naming including GitHub Actions, GitHub Copilot, and GitHub Codespaces.", claimRefs: ["b_c2"] }],
                  },
                  {
                    heading: "Public Reputation and Customer Perception",
                    blocks: [{ type: "paragraph", text: "On Trustpilot (2,400 reviews, 2.1/5 aggregate rating), users commend repository reliability while reporting recurring dissatisfaction with automated account suspension and billing support. Trustpilot reflects self-selected reviewers rather than the full 100 million developer base.", claimRefs: ["b_c3"] }],
                  },
                ],
                claims: [
                  { ref: "b_c1", text: "GitHub serves 100 million developers with Free, Team ($4/user/month), and Enterprise ($21/user/month) plans and developer-first brand voice.", evidenceIds: ["e1"], kind: "fact", conflict: false },
                  { ref: "b_c2", text: "GitHub brand guidelines define the Invertocat logo, Octocat mascot, Mona Sans, Hubot Sans, dark monochrome palette (#0d1117), and master-brand naming across Actions, Copilot, and Codespaces.", evidenceIds: ["e2", "e3"], kind: "fact", conflict: false },
                  { ref: "b_c3", text: "Across 2,400 Trustpilot reviews (2.1/5 rating), reviewers praise reliability while criticizing automated account suspension and billing support.", evidenceIds: ["e4", "e5", "e6"], kind: "fact", conflict: false },
                ],
                missingInformation: [],
                conflicts: [],
              });
            },
          },
        ),
      );
    };

    // Case 1: Recovery succeeds -> 1-section collapse automatically recovers to 8 sections & passes gate!
    const recovered = await runScenario("standard", true);
    assert.equal(aiCallCount, 2, "Should trigger exactly 1 bounded continuation batch for omitted sections");
    assert.equal(fetchPageCount, 4, "Recovery must NOT re-scrape websites");
    assert.ok((recovered.report?.sections.length ?? 0) >= 7, `Recovered sections expected >= 7, got ${recovered.report?.sections.length}`);
    assert.equal(recovered.report?.qualityGate?.passed, true, `Recovered report should pass quality gate: ${JSON.stringify(recovered.report?.qualityGate?.failedChecks)} / ${JSON.stringify(recovered.report?.qualityGate?.mandatoryFailures)}`);
    assert.equal(recovered.status, "completed");

    // Case 2: Recovery unavailable -> incomplete 1-section draft MUST fail mandatory gate & become status: "partial"!
    const blocked = await runScenario("standard", false);
    assert.equal(blocked.report?.qualityGate?.passed, false, "Incomplete 1-section draft must FAIL quality gate");
    assert.ok((blocked.report?.qualityGate?.mandatoryFailures.length ?? 0) >= 1, "Must trigger mandatory failure");
    assert.equal(blocked.report?.status, "partial", "Incomplete draft must NEVER be marked complete");

    // Case 3: Fabricated URL & unsupported claim mandatory gate tests
    const tampered: Report = {
      ...recovered.report!,
      executiveSummary: { ...recovered.report!.executiveSummary, text: "See https://fabricated-source.example/fake for details." },
      claims: [
        ...recovered.report!.claims,
        { id: "clm_bad", text: "Revenue reached $99 billion in 2025.", sourceIds: [], excerpts: [], status: "UNVERIFIED", kind: "fact", limitations: [] },
      ],
    };
    const tamperedGate = evaluateReportQualityGate({
      report: tampered,
      plan: recovered.report!.plan!,
      sources: [],
      passages: [],
      evidenceMatrix: recovered.report!.evidenceMatrix ?? [],
    });
    assert.equal(tamperedGate.passed, false);
    assert.ok(tamperedGate.mandatoryFailures.some((f) => f.includes("FABRICATED_SOURCE_URL")));
    assert.ok(tamperedGate.mandatoryFailures.some((f) => f.includes("UNSUPPORTED_MATERIAL_CLAIM")));

    return `recovered 1 -> ${recovered.report!.sections.length} sections (score ${recovered.report!.qualityGate!.score}/100, 0 re-scrapes); unrecovered 1-section blocked as partial; fabricated URL & unsupported claim mandatory failures enforced`;
  });

  // =========================================================================
  // SECTION 16: CROSS-WEBSITE REGRESSION BENCHMARKS (B, C, D, E, F)
  // (Benchmark A GitHub Brand Analysis already tested end-to-end above!)
  // =========================================================================
  await test("S16 Benchmark B: Gamma — Product & Pricing Analysis (with pricing conflict preservation)", async () => {
    const out = await withMockEnv({ GEMINI_API_KEY: "mock-gem" }, () =>
      runResearch(
        { url: "https://gamma.app/", mode: "product_pricing", depth: "quick", reportLength: "concise", external: true, pdf: false },
        () => {},
        undefined,
        {
          fetchPage: async (u) =>
            u.includes("gamma.app")
              ? mkPage(u, "Gamma — AI Presentations", "Gamma creates presentations, docs, and webpages with AI. Free plan includes 400 AI credits. Plus plan costs $8 per user/month billed annually ($10/month monthly). Pro plan costs $15 per user/month with custom fonts and analytics. Limitations: offline editing is unavailable and PowerPoint export occasionally shifts complex layouts.")
              : mkPage(u, "Gamma Independent Review", "Reviewers highlight fast deck generation for solo creators and teams, competing with Canva, Tome, and Beautiful.ai. An older 2024 review lists the Plus plan at $10 per user/month annually, conflicting with Gamma's current $8 annual pricing."),
          discover: async () => ({ candidates: [], robotsChecked: true, sitemapsChecked: 0, warnings: [] }),
          search: async () => ({ results: [mkSearch("https://g2.com/products/gamma/reviews", "Gamma Reviews on G2", "G2 reviewers compare Gamma against Canva and Beautiful.ai and note Plus plan pricing at $10 per month.")] }),
          fetchImpl: async () =>
            geminiJsonRes({
              title: "Gamma Product and Pricing Analysis",
              executiveSummary: { text: "Gamma provides AI presentation, doc, and webpage creation across Free, Plus ($8/user/month annual vs $10/month in an older G2 review), and Pro ($15/user/month) tiers.", claimRefs: ["c1", "c2"] },
              keyFindings: [
                { text: "Official pricing lists Free (400 credits), Plus ($8/user/month annually), and Pro ($15/user/month).", claimRefs: ["c1"] },
                { text: "Sources conflict on Plus annual pricing ($8 vs $10 reported on G2).", claimRefs: ["c2"] },
              ],
              sections: [
                { heading: "Product Overview and Core Architecture", blocks: [{ type: "paragraph", text: "Gamma generates presentations, documents, and webpages via an AI workflow targeting solo creators and teams.", claimRefs: ["c1"] }] },
                { heading: "Main Capabilities and Feature Breakdown", blocks: [{ type: "paragraph", text: "Capabilities include AI deck generation, custom fonts, and analytics on Pro, though offline editing is unavailable and PowerPoint exports can shift complex layouts.", claimRefs: ["c1"] }] },
                { heading: "End-to-End Product Workflow", blocks: [{ type: "paragraph", text: "Users start on the Free tier with 400 AI credits and export decks to PowerPoint or web links.", claimRefs: ["c1"] }] },
                {
                  heading: "Pricing Tiers and Packaging Matrix",
                  blocks: [
                    {
                      type: "table",
                      caption: "Gamma Pricing Tiers",
                      columns: ["Tier", "Price", "Key Limits"],
                      rows: [
                        { cells: ["Free", "$0", "400 AI credits"], claimRefs: ["c1"] },
                        { cells: ["Plus", "$8/user/month annual ($10 monthly; G2 review cites $10)", "Expanded usage"], claimRefs: ["c1", "c2"] },
                        { cells: ["Pro", "$15/user/month", "Custom fonts & analytics"], claimRefs: ["c1"] },
                      ],
                      claimRefs: ["c1", "c2"],
                    },
                  ],
                },
                { heading: "Billing Mechanics, Quotas, and Usage Limits", blocks: [{ type: "paragraph", text: "Competing with Canva, Tome, and Beautiful.ai, G2 reviewers note strong speed while an older G2 listing conflicts on Plus annual pricing ($10 vs $8 official).", claimRefs: ["c2"] }] },
              ],
              claims: [
                { ref: "c1", text: "Gamma offers Free (400 credits), Plus ($8/user/month annual, $10 monthly), and Pro ($15/user/month) with no offline editing.", evidenceIds: ["e1"], kind: "fact", conflict: false },
                { ref: "c2", text: "G2 review lists Plus at $10 per user/month annually, conflicting with Gamma's official $8 annual pricing.", evidenceIds: ["e1", "e2"], kind: "fact", conflict: true },
              ],
              missingInformation: [],
              conflicts: [],
            }),
        },
      ),
    );
    assert.equal(out.status, "completed");
    assert.ok(out.report!.conflicts.length >= 1, "Pricing conflict must be detected and preserved");
    assert.ok(out.report!.claims.some((c) => c.status === "CONFLICTING"), "Conflicting claim status must be marked");
    assert.equal(out.report!.qualityGate?.passed, true, `Gamma gate failed: ${JSON.stringify(out.report!.qualityGate?.failedChecks)}`);
    return `conflict preserved (${out.report!.conflicts.length}), gate score ${out.report!.qualityGate!.score}/100`;
  });

  await test("S16 Benchmark C: Stripe — Business Model Analysis", async () => {
    const out = await withMockEnv({ GEMINI_API_KEY: "mock-gem" }, () =>
      runResearch(
        { url: "https://stripe.com/", mode: "business_model", depth: "quick", reportLength: "concise", external: true, pdf: false },
        () => {},
        undefined,
        {
          fetchPage: async (u) =>
            u.includes("stripe.com")
              ? mkPage(u, "Stripe — Financial Infrastructure", "Stripe provides payment processing, Billing, Connect, and Radar for internet businesses from startups to global enterprises. Standard US card pricing is 2.9% + $0.30 per successful card charge, with custom volume enterprise contracts.")
              : mkPage(u, "Stripe Business Model Analysis", "Analysts note Stripe monetizes primarily through transaction fees (2.9% + $0.30) plus software-as-a-service modules like Stripe Billing (0.7% of volume) and Connect marketplace infrastructure, competing against Adyen and PayPal Braintree."),
          discover: async () => ({ candidates: [], robotsChecked: true, sitemapsChecked: 0, warnings: [] }),
          search: async () => ({ results: [mkSearch("https://stratechery.com/stripe-business-model", "Stripe Business Model", "Stripe monetizes through transaction fees and Billing/Connect software.")] }),
          fetchImpl: async () =>
            geminiJsonRes({
              title: "Stripe Business Model Analysis",
              executiveSummary: { text: "Stripe combines transaction-based payment processing (2.9% + $0.30) with SaaS revenue modules including Billing and Connect across startup and enterprise segments.", claimRefs: ["c1", "c2"] },
              keyFindings: [{ text: "Core card processing charges 2.9% + $0.30 per charge alongside Billing (0.7%) and custom enterprise volume pricing.", claimRefs: ["c1", "c2"] }],
              sections: [
                { heading: "Executive Value Proposition and Core Offering", blocks: [{ type: "paragraph", text: "Stripe delivers API-first financial infrastructure encompassing Payments, Billing, Connect, and Radar.", claimRefs: ["c1"] }] },
                { heading: "Revenue Streams and Monetization Mechanics", blocks: [{ type: "paragraph", text: "Stripe generates revenue primarily from per-transaction card processing fees (2.9% + $0.30) supplemented by software fees such as Billing at 0.7% of volume.", claimRefs: ["c1", "c2"] }] },
                { heading: "Pricing Architecture and Packaging Strategy", blocks: [{ type: "paragraph", text: "Self-serve transparent usage pricing serves startups while custom volume contracts serve large enterprises.", claimRefs: ["c1"] }] },
                { heading: "Free-to-Paid Funnel and Expansion Levers", blocks: [{ type: "paragraph", text: "Accounts expand revenue naturally with payment volume and multi-product adoption across Billing, Connect, and Radar.", claimRefs: ["c1", "c2"] }] },
                { heading: "Customer Segments and Ideal Buyer Profiles", blocks: [{ type: "paragraph", text: "Stripe serves internet startups, SaaS platforms, marketplaces, and enterprises, competing directly with Adyen and PayPal Braintree.", claimRefs: ["c1", "c2"] }] },
              ],
              claims: [
                { ref: "c1", text: "Stripe charges 2.9% + $0.30 per US card charge and offers Payments, Billing, Connect, Radar, and custom enterprise pricing.", evidenceIds: ["e1"], kind: "fact", conflict: false },
                { ref: "c2", text: "External analysis highlights Stripe Billing (0.7% of volume) and competition with Adyen and PayPal Braintree.", evidenceIds: ["e2"], kind: "fact", conflict: false },
              ],
              missingInformation: [],
              conflicts: [],
            }),
        },
      ),
    );
    assert.equal(out.status, "completed");
    assert.equal(out.report!.qualityGate?.passed, true, `Stripe gate failed: ${JSON.stringify(out.report!.qualityGate?.failedChecks)}`);
    return `gate score ${out.report!.qualityGate!.score}/100 across ${out.report!.sections.length} sections`;
  });

  await test("S16 Benchmark D: Two-URL Website Comparison (Linear vs Jira)", async () => {
    const out = await withMockEnv({ GEMINI_API_KEY: "mock-gem" }, () =>
      runResearch(
        {
          url: "https://linear.app/",
          extraUrls: ["https://www.atlassian.com/software/jira"],
          urlRelationship: "compare",
          mode: "comparison",
          depth: "quick",
          reportLength: "concise",
          external: false,
          pdf: false,
        },
        () => {},
        undefined,
        {
          fetchPage: async (u) =>
            u.includes("linear.app")
              ? mkPage(u, "Linear — Issue Tracking", "Linear is a fast issue tracking and product planning tool built for software teams. Free plan supports unlimited members with 250 issues; Basic costs $8/user/month and Business costs $14/user/month.")
              : mkPage(u, "Jira — Atlassian Project Tracking", "Jira by Atlassian provides agile boards, customizable workflows, and enterprise permissions. Free supports up to 10 users; Standard costs $7.53/user/month and Premium costs $13.53/user/month."),
          discover: async () => ({ candidates: [], robotsChecked: true, sitemapsChecked: 0, warnings: [] }),
          fetchImpl: async () =>
            geminiJsonRes({
              title: "Linear vs Jira Website Comparison",
              executiveSummary: { text: "Linear emphasizes speed and opinionated product workflows ($8-$14/user/month), whereas Atlassian Jira emphasizes customizable agile workflows and enterprise permissions ($7.53-$13.53/user/month).", claimRefs: ["c1", "c2"] },
              keyFindings: [
                { text: "Linear Free allows unlimited members (250 issues), while Jira Free caps at 10 users.", claimRefs: ["c1", "c2"] },
              ],
              sections: [
                { heading: "Compared Entities Overview", blocks: [{ type: "paragraph", text: "Linear targets streamlined software teams while Jira by Atlassian serves customizable agile and enterprise project tracking.", claimRefs: ["c1", "c2"] }] },
                { heading: "Core Offerings and Scope Comparison", blocks: [{ type: "paragraph", text: "Both provide issue tracking; Jira adds deep workflow customization and enterprise permissions while Linear prioritizes speed.", claimRefs: ["c1", "c2"] }] },
                {
                  heading: "Feature and Capability Matrix",
                  blocks: [
                    {
                      type: "table",
                      caption: "Linear vs Jira",
                      columns: ["Criterion", "Linear", "Jira"],
                      rows: [
                        { cells: ["Free Tier", "Unlimited members, 250 issues", "Up to 10 users"], claimRefs: ["c1", "c2"] },
                        { cells: ["Paid Pricing", "$8 Basic / $14 Business per user/month", "$7.53 Standard / $13.53 Premium per user/month"], claimRefs: ["c1", "c2"] },
                      ],
                      claimRefs: ["c1", "c2"],
                    },
                  ],
                },
                { heading: "Workflow, Onboarding, and Usability Comparison", blocks: [{ type: "paragraph", text: "Linear focuses on fast opinionated product planning, while Jira focuses on configurable agile boards.", claimRefs: ["c1", "c2"] }] },
                { heading: "Side-by-Side Comparison Matrix", blocks: [{ type: "paragraph", text: "Linear's $8/$14 plans vs Jira's $7.53/$13.53 plans reflect different free-tier caps and customization trade-offs.", claimRefs: ["c1", "c2"] }] },
              ],
              claims: [
                { ref: "c1", text: "Linear offers Free (unlimited members, 250 issues), Basic ($8/user/month), and Business ($14/user/month).", evidenceIds: ["e1"], kind: "fact", conflict: false },
                { ref: "c2", text: "Jira offers Free (up to 10 users), Standard ($7.53/user/month), and Premium ($13.53/user/month) with customizable workflows.", evidenceIds: ["e2"], kind: "fact", conflict: false },
              ],
              missingInformation: [],
              conflicts: [],
            }),
        },
      ),
    );
    assert.equal(out.status, "completed");
    assert.equal(out.report!.urlCoverage?.length, 2, "Both URLs must have independent urlCoverage records");
    assert.ok(out.report!.urlCoverage!.every((c) => c.pagesRetrieved === 1 && c.role === "compared"));
    assert.equal(out.report!.qualityGate?.passed, true, `Comparison gate failed: ${JSON.stringify(out.report!.qualityGate?.failedChecks)}`);
    return `both URLs independently covered (2/2), gate score ${out.report!.qualityGate!.score}/100`;
  });

  await test("S16 Benchmark E: Small business with sparse public info (honest limitations, no fabricated history)", async () => {
    const out = await withMockEnv({ GEMINI_API_KEY: "mock-gem" }, () =>
      runResearch(
        { url: "https://oakridgebakery.example/", mode: "company_profile", depth: "quick", reportLength: "standard", external: false, pdf: false },
        () => {},
        undefined,
        {
          fetchPage: async (u) =>
            mkPage(u, "Oakridge Bakery — Portland", "Oakridge Bakery is a neighborhood sourdough bakery in Portland open Tuesday through Sunday from 7 AM to 2 PM. Menu items include country sourdough loaves ($9) and seasonal pastries."),
          discover: async () => ({ candidates: [], robotsChecked: true, sitemapsChecked: 0, warnings: [] }),
          fetchImpl: async () =>
            geminiJsonRes({
              title: "Oakridge Bakery Company Profile",
              executiveSummary: { text: "Oakridge Bakery is a local sourdough bakery in Portland operating Tuesday through Sunday (7 AM to 2 PM) selling $9 sourdough loaves and pastries. Founding history, leadership, and revenue are not publicly disclosed on the website.", claimRefs: ["c1"] },
              keyFindings: [{ text: "Public information confirms Portland location, operating hours (Tue-Sun, 7 AM-2 PM), and $9 sourdough loaves, with no public disclosures on founders or funding.", claimRefs: ["c1"] }],
              sections: [
                { heading: "Company Overview and History", blocks: [{ type: "paragraph", text: "Oakridge Bakery operates as a neighborhood sourdough bakery in Portland open Tuesday through Sunday from 7 AM to 2 PM. Founding dates and ownership names are not publicly disclosed.", claimRefs: ["c1"] }] },
                { heading: "Products, Services, and Capabilities", blocks: [{ type: "paragraph", text: "Documented offerings consist of country sourdough loaves priced at $9 and seasonal pastries.", claimRefs: ["c1"] }] },
              ],
              claims: [
                { ref: "c1", text: "Oakridge Bakery in Portland operates Tue-Sun 7 AM-2 PM and sells country sourdough loaves for $9 and seasonal pastries.", evidenceIds: ["e1"], kind: "fact", conflict: false },
              ],
              missingInformation: [
                "Founders, founding date, and legal ownership are not publicly disclosed.",
                "Business model revenue, funding, and competitive landscape details are unavailable in public sources.",
              ],
              conflicts: [],
            }),
        },
      ),
    );
    assert.equal(out.status, "completed", `Sparse small business should complete gracefully: ${JSON.stringify(out.report?.qualityGate?.mandatoryFailures)}`);
    assert.ok(out.report!.missingInformation.length >= 2, "Must transparently report missing founders/revenue");
    assert.equal(out.report!.qualityGate?.mandatoryFailures.length, 0, "Sparse evidence honest short report must NOT fail mandatory length gate");
    return `honest sparse report passed without fabricated founders/revenue (score ${out.report!.qualityGate!.score}/100)`;
  });

  await test("S16 Benchmark F: Inaccessible primary website (alternative public discovery & graceful limitations)", async () => {
    const out = await withMockEnv({ GEMINI_API_KEY: "mock-gem" }, () =>
      runResearch(
        { url: "https://blocked-corp.example/", mode: "website_summary", depth: "quick", reportLength: "concise", external: true, pdf: false },
        () => {},
        undefined,
        {
          fetchPage: async (u) => {
            if (u.includes("blocked-corp.example")) throw new Error("HTTP 403 Forbidden");
            return mkPage(u, "Blocked Corp Overview — TechCrunch", "Blocked Corp builds supply-chain compliance software for logistics firms, founded in 2021 with offices in Austin. Enterprise subscriptions start at $500/month according to published partner coverage.");
          },
          discover: async () => ({ candidates: [], robotsChecked: false, sitemapsChecked: 0, warnings: [] }),
          search: async () => ({
            results: [
              mkSearch("https://techcrunch.com/blocked-corp-profile", "Blocked Corp Overview — TechCrunch", "Blocked Corp builds supply-chain compliance software for logistics firms founded in 2021."),
            ],
          }),
          fetchImpl: async () =>
            geminiJsonRes({
              title: "Blocked Corp Website Summary (via Independent Public Sources)",
              executiveSummary: { text: "Direct access to blocked-corp.example failed, so this summary relies on independent TechCrunch reporting describing Blocked Corp's supply-chain compliance software founded in 2021 ($500/month enterprise plans).", claimRefs: ["c1"] },
              keyFindings: [{ text: "TechCrunch reports Blocked Corp builds supply-chain compliance software founded in 2021 with enterprise subscriptions starting at $500/month.", claimRefs: ["c1"] }],
              sections: [
                { heading: "Website and Entity Overview", blocks: [{ type: "paragraph", text: "Blocked Corp could not be read directly; independent reporting on TechCrunch identifies it as an Austin-based supply-chain compliance software company founded in 2021.", claimRefs: ["c1"] }] },
                { heading: "Pricing and Access Model", blocks: [{ type: "paragraph", text: "Third-party coverage notes enterprise subscriptions starting at $500/month, though official pricing pages could not be directly verified.", claimRefs: ["c1"] }] },
              ],
              claims: [
                { ref: "c1", text: "TechCrunch reports Blocked Corp builds supply-chain compliance software, was founded in 2021 in Austin, and offers enterprise plans starting at $500/month.", evidenceIds: ["e1"], kind: "fact", conflict: false },
              ],
              missingInformation: ["Official website pages on blocked-corp.example could not be retrieved directly."],
              conflicts: [],
            }),
        },
      ),
    );
    assert.equal(out.status, "completed");
    assert.ok(out.report!.limitations.some((l) => /blocked-corp\.example/i.test(l)), "Primary site inaccessibility must be disclosed in limitations");
    assert.equal(out.report!.sources[0].ownership, "THIRD_PARTY_REPORTING", "Fallback source must NOT be misclassified as official");
    assert.equal(out.report!.qualityGate?.mandatoryFailures.length, 0);
    return `fallback public discovery succeeded with transparent limitations (score ${out.report!.qualityGate!.score}/100)`;
  });

  // =========================================================================
  // AWRA V3.2.4: LIVE BENCHMARK REGRESSION SUITE (6 CONFIRMED BUGS + GATE)
  // =========================================================================
  const mkResearchSource = (
    id: string,
    url: string,
    title: string,
    text: string,
    targetEntities: ReturnType<typeof resolveEntityInfo>[],
    opts: Partial<ResearchSource> = {},
  ): ResearchSource => {
    const owned = classifySourceOwnership(url, targetEntities, { title, snippet: text });
    const domain = new URL(url).hostname.replace(/^www\./, "");
    const auth = assessSourceAuthority({
      url,
      title,
      snippet: text,
      ownership: owned.ownership,
      documentPurpose: owned.documentPurpose,
      targetEntities,
    });
    return {
      id,
      url,
      canonicalUrl: url.split("#")[0],
      title,
      domain,
      hostingDomain: owned.hostingDomain,
      publisher: owned.publisher,
      contentAuthor: owned.contentAuthor,
      ownership: owned.ownership,
      documentPurpose: owned.documentPurpose,
      authorityTier: auth.tier,
      authorityNotes: auth.notes,
      provenance: owned.provenance,
      type: owned.ownership === "CUSTOMER_REVIEW" ? "independent_review" : owned.ownership === "TARGET_OFFICIAL" ? "official_website" : "news_article",
      origin: opts.origin ?? "web_search",
      accessDate: "2026-12-07T00:00:00Z",
      text,
      excerpts: [],
      extractionMethod: opts.completeness === "search_snippet_only" ? "search_snippet" : "fetch_cheerio",
      extractionStatus: "ok",
      completeness: opts.completeness ?? "full_page",
      ...opts,
    };
  };

  await test("V3.2.4-A: Conflict detection eliminates identical values & cross-year growth milestones while preserving real conflicts", () => {
    const entity = [resolveEntityInfo("https://acme-dev.example/")];
    const nonConflictSources: ResearchSource[] = [
      mkResearchSource("s1", "https://acme-dev.example/about", "About AcmeDev", "AcmeDev was founded in 2008 and officially launched in 2009. In 2012, AcmeDev reached 1 million users.", entity, { publishedDate: "2025-01-01" }),
      mkResearchSource("s2", "https://techcrunch.com/acmedev-2008", "AcmeDev History", "Founded in 2008 by Jane Roe and John Doe, AcmeDev was incorporated in 2008. In 2022, AcmeDev surpassed 94 million developers and 90 million users.", entity, { publishedDate: "2022-11-01" }),
      mkResearchSource("s3", "https://en.wikipedia.org/wiki/AcmeDev", "AcmeDev — Wikipedia", "AcmeDev (founded 2008) announced its acquisition by MegaCorp in June 2018 and completed the acquisition in October 2018. By 2025, it hosted more than 150 million developers.", entity, { publishedDate: "2025-06-01" }),
      mkResearchSource("s4", "https://reuters.com/acmedev-2008", "AcmeDev Profile", "Established in 2008, AcmeDev offers Pro at $10 per user/month billed annually or $12 per user/month billed monthly.", entity, { publishedDate: "2025-03-01" }),
      mkResearchSource("s5", "https://forbes.com/acmedev-2008", "AcmeDev Overview", "Founded in 2008, AcmeDev charges $10 per user/month annually for Pro.", entity, { publishedDate: "2025-04-01" }),
    ];

    const none = detectConflicts(nonConflictSources);
    assert.equal(none.length, 0, `Expected 0 false conflicts on historical milestones & identical 2008 founding years, got: ${JSON.stringify(none)}`);

    // Now add a genuinely conflicting source (wrong acquisition completion year + conflicting same-year 2025 developer count)
    const withRealConflict = [
      ...nonConflictSources,
      mkResearchSource("s6", "https://medium.com/analyst/acmedev-ownership", "Who Owns AcmeDev", "AcmeDev was acquired by MegaCorp in 2012 for $7.5 billion. In 2025, AcmeDev reported 60 million developers.", entity, { publishedDate: "2025-07-01" }),
    ];
    const real = detectConflicts(withRealConflict);
    assert.ok(real.some((c) => /acquisition completion/i.test(c.topic)), `Must detect genuine acquisition year conflict (2012 vs 2018), got: ${JSON.stringify(real)}`);
    assert.ok(real.some((c) => /developer/i.test(c.topic) && /2025/.test(c.topic)), `Must detect genuine same-year 2025 developer count conflict, got: ${JSON.stringify(real)}`);
    for (const c of real) {
      const distinctValues = new Set(c.values.map((v) => v.value.toLowerCase().trim()));
      const distinctSources = new Set(c.values.map((v) => v.sourceId));
      assert.ok(distinctValues.size >= 2, `Conflict "${c.topic}" must display >=2 distinct values`);
      assert.ok(distinctSources.size >= 2, `Conflict "${c.topic}" must cite >=2 distinct sources`);
    }
    return `0 false conflicts across identical years/milestones/cadences; ${real.length} real comparable conflicts detected with deduplicated values`;
  });

  await test("V3.2.4-B: First-party sample/template/skill repos excluded from corporate brand evidence across companies", () => {
    const ghEntity = [resolveEntityInfo("https://github.com/")];
    const stripeEntity = [resolveEntityInfo("https://stripe.com/")];

    const ghSkill = classifySourceOwnership(
      "https://github.com/github/awesome-copilot/blob/main/skills/gtm-positioning-strategy/SKILL.md",
      ghEntity,
      {
        title: "awesome-copilot/skills/gtm-positioning-strategy/SKILL.md",
        snippet: "Generic GTM positioning strategy template skill for AI agents.",
      },
    );
    assert.equal(ghSkill.documentPurpose, "sample_or_template_repo");
    assert.equal(ghSkill.ownership, "COMMUNITY_CONTENT");

    const stripeSample = classifySourceOwnership(
      "https://github.com/stripe/samples/blob/main/templates/positioning-guide.md",
      stripeEntity,
      {
        title: "Stripe sample template",
        snippet: "Example template code.",
      },
    );
    assert.equal(stripeSample.documentPurpose, "sample_or_template_repo");
    assert.equal(stripeSample.ownership, "COMMUNITY_CONTENT");

    const officialBrand = classifySourceOwnership("https://brand.github.com/", ghEntity, {
      title: "GitHub Brand",
      snippet: "Official logo and color rules.",
    });
    assert.equal(officialBrand.ownership, "OFFICIAL_DOCUMENTATION");
    assert.notEqual(officialBrand.documentPurpose, "sample_or_template_repo");

    const searchPenalty = scoreSearchResultRelevance(
      {
        title: "awesome-copilot/skills/gtm-positioning-strategy/SKILL.md",
        url: "https://github.com/github/awesome-copilot/blob/main/skills/gtm-positioning-strategy/SKILL.md",
        domain: "github.com",
        snippet: "Generic GTM positioning strategy template skill.",
      },
      ["github.com"],
      ["github"],
      ghEntity,
    );
    assert.ok(searchPenalty <= 0, `Sample/skill repo should receive negative search relevance score, got ${searchPenalty}`);

    const skillSrc = mkResearchSource(
      "src_skill",
      "https://github.com/github/awesome-copilot/blob/main/skills/gtm-positioning-strategy/SKILL.md",
      "awesome-copilot SKILL.md",
      "Generic GTM positioning strategy template for product launches.",
      ghEntity,
    );
    const brandSrc = mkResearchSource(
      "src_brand",
      "https://brand.github.com/",
      "GitHub Brand Guidelines",
      "GitHub official brand guidelines standardize the Invertocat logo, Octocat mascot, Mona Sans and Hubot Sans typefaces, clearspace rules, and monochrome dark graphite (#0d1117) color palette across official products.",
      ghEntity,
    );
    const { relevant, rejected } = filterRelevantSources([skillSrc, brandSrc], ghEntity);
    assert.ok(rejected.some((s) => s.id === "src_skill"), "Sample/skill repo must be rejected before synthesis");
    assert.ok(relevant.some((s) => s.id === "src_brand"), "Official brand guide must remain relevant");
    return `sample/template/skill repos classified & rejected across companies while official brand docs preserved`;
  });

  await test("V3.2.4-C: Meaningful page metadata (hero title/description) receives attributable e# passage ID without duplicating body text", () => {
    const plan = buildPlan({ url: "https://novacloud.example/", mode: "brand", depth: "quick", reportLength: "concise", external: false, pdf: false });
    const entities = plan.targetEntities ?? [];
    const sHome = mkResearchSource(
      "src_home",
      "https://novacloud.example/",
      "NovaCloud · Build faster without limits",
      "NovaCloud provides managed Kubernetes clusters and observability pipelines for engineering organizations worldwide.",
      entities,
      { origin: "user_provided", metaDescription: "Ship resilient infrastructure in minutes with NovaCloud global edge orchestration." },
    );
    const sRedundant = mkResearchSource(
      "src_about",
      "https://novacloud.example/about",
      "NovaCloud — Managed Kubernetes",
      "NovaCloud delivers managed Kubernetes clusters with automated scaling and security.",
      entities,
      { origin: "site_discovery" },
    );
    const passages = buildEvidence([sHome, sRedundant], plan, "", 12_000, 6);
    const titlePassage = passages.find((p) => p.sourceId === "src_home" && p.text.startsWith("[Page metadata — title]:"));
    const descPassage = passages.find((p) => p.sourceId === "src_home" && p.text.startsWith("[Page metadata — description]:"));
    const redundantMeta = passages.find((p) => p.sourceId === "src_about" && p.text.startsWith("[Page metadata"));
    assert.ok(titlePassage && /^e\d+$/.test(titlePassage.id), "Distinct homepage tagline title must receive an attributable e# passage ID");
    assert.ok(descPassage && /^e\d+$/.test(descPassage.id), "Distinct meta description must receive an attributable e# passage ID");
    assert.equal(redundantMeta, undefined, "Title already covered by body text should not emit redundant metadata passage");
    assert.ok(!passages[0].text.startsWith("[Page metadata"), "Substantive body content should remain e1 ahead of metadata lines");
    return `distinct title (${titlePassage.id}) & meta description (${descPassage.id}) attributable; redundant title skipped`;
  });

  await test("V3.2.4-D: Multi-signal parasite-SEO authority filter & cross-platform review pagination collapse", () => {
    const entities = [resolveEntityInfo("https://github.com/")];
    const parasiteUrls = [
      { url: "https://metabase.cityofsanctuary.org/article/github-brand-story", title: "GitHub Brand Story Analysis" },
      { url: "https://api.simongjewelry.com/post/who-owns-github-shocking-truth", title: "Who Owns GitHub? The Shocking Truth Revealed" },
      { url: "https://pocketguides.animaldiversity.org/blog/github-history-explained", title: "GitHub History Explained: You Won't Believe What Happened" },
    ];
    for (const p of parasiteUrls) {
      const src = mkResearchSource(`src_${p.url.slice(8, 14)}`, p.url, p.title, "GitHub was founded in 2008 and acquired by Microsoft.", entities);
      assert.equal(src.authorityTier, "suspicious", `${p.url} must be flagged suspicious by multi-signal heuristics`);
      const score = scoreSearchResultRelevance({ title: p.title, url: p.url, domain: src.domain, snippet: src.text }, ["github.com"], ["github"], entities);
      assert.ok(score <= 0, `Suspicious parasite-SEO result ${p.url} must receive negative relevance score, got ${score}`);
    }

    const reputable = mkResearchSource("src_tc", "https://techcrunch.com/2018/06/04/microsoft-github", "Microsoft Acquires GitHub", "Microsoft announced the $7.5 billion acquisition of GitHub in June 2018.", entities);
    assert.equal(reputable.authorityTier, "high", "Reputable independent reporting should get high authority");

    // Review pagination collapse across softwarefinder.com and sourceforge.net
    const store = new SourceStore();
    const rev1 = mkResearchSource("r1", "https://softwarefinder.com/project-management-software/github/reviews?page=6", "GitHub Reviews", "Verified reviews highlight pros and cons of GitHub repository workflows.", entities);
    const rev2 = mkResearchSource("r2", "https://softwarefinder.com/project-management-software/github/reviews?page=81", "GitHub Reviews", "More verified reviews discussing GitHub billing and collaboration.", entities);
    const rev3 = mkResearchSource("r3", "https://sourceforge.net/software/product/GitHub/reviews?page=2", "GitHub Reviews — SourceForge", "SourceForge user ratings and pros/cons for GitHub.", entities);
    const rev4 = mkResearchSource("r4", "https://sourceforge.net/software/product/GitHub/reviews?page=9", "GitHub Reviews — SourceForge", "Additional SourceForge customer reviews.", entities);
    assert.equal(rev1.ownership, "CUSTOMER_REVIEW");
    assert.equal(rev3.ownership, "CUSTOMER_REVIEW");
    store.add(rev1);
    store.add(rev2);
    store.add(rev3);
    store.add(rev4);
    assert.equal(store.all().filter((s) => s.domain.includes("softwarefinder")).length, 1, "Paginated softwarefinder reviews must collapse to 1 canonical source");
    assert.equal(store.all().filter((s) => s.domain.includes("sourceforge")).length, 1, "Paginated sourceforge reviews must collapse to 1 canonical source");
    return `3 parasite-SEO domains flagged suspicious & rejected; paginated reviews collapsed (4 -> 2 canonical sources)`;
  });

  await test("V3.2.4-E: Overlapping query deduplication & Product Ecosystem section mapping", () => {
    const plan = buildPlan({
      url: "https://github.com/",
      mode: "brand",
      depth: "standard",
      reportLength: "standard",
      external: true,
      pdf: false,
      plan: {
        addedObjectives: ["Identify the founders, founding history and major ownership changes."],
        scopeAction: "add_objective",
      },
    });
    const founderQueries = plan.searchQueries.filter((q) => /founder|founding|history|acquisition/i.test(q));
    assert.equal(founderQueries.length, 1, `Overlapping founder/history queries must deduplicate to 1, got: ${JSON.stringify(founderQueries)}`);
    const ecosystemObj = plan.objectives?.find((o) => /Product Ecosystem/i.test(o.text));
    assert.ok(ecosystemObj, "Product Ecosystem objective must exist in Brand Analysis plan");
    assert.ok(
      ecosystemObj.sectionMapping.some((s) => /Product Ecosystem and Tier Naming Strategy/i.test(s)),
      `Product Ecosystem objective must map to Product Ecosystem and Tier Naming Strategy, got: ${JSON.stringify(ecosystemObj.sectionMapping)}`,
    );
    return `5 distinct non-overlapping queries (1 founder/history query); Product Ecosystem mapped accurately`;
  });

  await test("V3.2.4-F: Quality gate rejects deliberately defective reports (omitted section, sample repo, suspicious source, degenerate conflict)", () => {
    const plan = buildPlan({ url: "https://github.com/", mode: "brand", depth: "standard", reportLength: "standard", external: true, pdf: false });
    const entities = plan.targetEntities ?? [];
    const sOfficial = mkResearchSource("s1", "https://brand.github.com/", "GitHub Brand", "GitHub official brand guidelines define the Invertocat logo, Mona Sans typography, monochrome dark colors, and master-brand naming across Copilot and Actions sub-brands.", entities, { origin: "user_provided" });
    const sSkill = mkResearchSource("s2", "https://github.com/github/awesome-copilot/blob/main/skills/gtm-positioning-strategy/SKILL.md", "SKILL.md", "Generic go-to-market positioning strategy template skill published inside a community awesome-copilot examples repository for reusable agent prompts.", entities);
    const sParasite = mkResearchSource("s3", "https://api.simongjewelry.com/post/github-brand-secrets", "GitHub Brand Secrets Revealed", "GitHub was founded in 2008 by four software developers in San Francisco and later acquired by Microsoft in 2018 according to syndicated articles.", entities);
    const passages = [
      { id: "e1", sourceId: "s1", text: "Invertocat logo, Mona Sans typography, monochrome dark colors.", kind: "text" as const, score: 5 },
      { id: "e2", sourceId: "s1", text: "Copilot and Actions follow GitHub master-brand sub-brand naming conventions.", kind: "text" as const, score: 5 },
      { id: "e3", sourceId: "s2", text: "Generic GTM positioning strategy template skill.", kind: "text" as const, score: 2 },
      { id: "e4", sourceId: "s3", text: "GitHub was founded in 2008 by four developers.", kind: "date" as const, score: 3 },
    ];
    const matrix = buildEvidenceMatrix(passages, [sOfficial, sSkill, sParasite], plan);

    const defectiveReport: Report = {
      id: "rep_bad",
      title: "Defective Brand Report",
      mode: "brand",
      modeLabel: "Brand Analysis",
      depth: "standard",
      reportLength: "standard",
      citationStyle: "full",
      status: "complete",
      websites: ["https://github.com/"],
      researchDate: "2026-12-07T00:00:00Z",
      executiveSummary: { text: "Brief summary of GitHub branding.", claimIds: ["c1"], cites: [1] },
      keyFindings: [{ id: "kf_1", text: "GitHub uses the Invertocat logo.", claimIds: ["c1"], cites: [1] }],
      sections: [
        { id: "sec_1", heading: "Visual Identity and Design Language", blocks: [{ type: "paragraph", text: "GitHub uses Invertocat and Mona Sans.", claimIds: ["c1"], cites: [1] }] },
        { id: "sec_2", heading: "Brand Voice, Tone, and Messaging Hierarchy", blocks: [{ type: "paragraph", text: "Messaging follows a generic GTM positioning framework.", claimIds: ["c2"], cites: [2] }] },
        { id: "sec_3", heading: "Brand History and Evolution", blocks: [{ type: "paragraph", text: "GitHub was founded in 2008.", claimIds: ["c3"], cites: [3] }] },
      ],
      claims: [
        { id: "c1", text: "GitHub uses the Invertocat logo and Mona Sans typography.", sourceIds: ["s1"], excerpts: [{ sourceId: "s1", text: passages[0].text }], status: "SUPPORTED", kind: "fact", limitations: [] },
        { id: "c2", text: "GitHub corporate messaging follows a GTM positioning framework.", sourceIds: ["s2"], excerpts: [{ sourceId: "s2", text: passages[2].text }], status: "SOURCE_REPORTED", kind: "fact", limitations: [] },
        { id: "c3", text: "GitHub was founded in 2008.", sourceIds: ["s3"], excerpts: [{ sourceId: "s3", text: passages[3].text }], status: "SOURCE_REPORTED", kind: "fact", limitations: [] },
      ],
      sources: [
        { id: "s1", n: 1, cited: true, title: sOfficial.title, url: sOfficial.url, canonicalUrl: sOfficial.canonicalUrl, domain: sOfficial.domain, type: "official_documentation", statementClass: "official", origin: "user_provided", extractionMethod: "fetch_cheerio", ownership: sOfficial.ownership, documentPurpose: sOfficial.documentPurpose, authorityTier: sOfficial.authorityTier, completeness: "full_page", accessDate: sOfficial.accessDate, excerpts: [passages[0].text, passages[1].text] },
        { id: "s2", n: 2, cited: true, title: sSkill.title, url: sSkill.url, canonicalUrl: sSkill.canonicalUrl, domain: sSkill.domain, type: "community_discussion", statementClass: "community", origin: "web_search", extractionMethod: "fetch_cheerio", ownership: sSkill.ownership, documentPurpose: sSkill.documentPurpose, authorityTier: sSkill.authorityTier, completeness: "full_page", accessDate: sSkill.accessDate, excerpts: [passages[2].text] },
        { id: "s3", n: 3, cited: true, title: sParasite.title, url: sParasite.url, canonicalUrl: sParasite.canonicalUrl, domain: sParasite.domain, type: "news_article", statementClass: "independent", origin: "web_search", extractionMethod: "fetch_cheerio", ownership: sParasite.ownership, documentPurpose: sParasite.documentPurpose, authorityTier: sParasite.authorityTier, completeness: "full_page", accessDate: sParasite.accessDate, excerpts: [passages[3].text] },
      ],
      citations: [
        { n: 1, sourceId: "s1" },
        { n: 2, sourceId: "s2" },
        { n: 3, sourceId: "s3" },
      ],
      conflicts: [
        {
          id: "x1",
          kind: "date",
          topic: "Year founded",
          values: [
            { value: "2008", sourceId: "s3", accessDate: "2026-12-07T00:00:00Z", excerpt: passages[3].text },
            { value: "2008", sourceId: "s1", accessDate: "2026-12-07T00:00:00Z", excerpt: passages[0].text },
          ],
          note: "Degenerate identical-value conflict.",
        },
      ],
      missingInformation: [],
      limitations: [],
      methodology: [],
      usage: { limits: { pages: 12, searches: 5, ai: 4 }, used: { pages: 3, searches: 2, ai: 1 }, pagesRetrieved: 3, estInputTokens: 1000, reportedTokens: 1200, aiAttempts: [] },
      warnings: [],
      plan,
      evidenceMatrix: matrix,
    };

    const gate = evaluateReportQualityGate({
      report: defectiveReport,
      plan,
      sources: [sOfficial, sSkill, sParasite],
      passages,
      evidenceMatrix: matrix,
    });
    assert.equal(gate.passed, false, "Defective report must FAIL quality gate");
    assert.equal(gate.verdict, "FAILED");
    assert.ok(gate.score < 70, `Defective report must NOT receive inflated score (got ${gate.score}/100)`);
    assert.ok(gate.mandatoryFailures.some((f) => f.includes("SILENT_SECTION_OMISSION")), `Must catch omitted evidence-backed section: ${JSON.stringify(gate.mandatoryFailures)}`);
    assert.ok(gate.mandatoryFailures.some((f) => f.includes("SAMPLE_REPO_AS_CORPORATE_STRATEGY")), `Must catch cited sample/skill repo: ${JSON.stringify(gate.mandatoryFailures)}`);
    assert.ok(gate.mandatoryFailures.some((f) => f.includes("SUSPICIOUS_SOURCE_INCLUDED")), `Must catch cited suspicious parasite-SEO source: ${JSON.stringify(gate.mandatoryFailures)}`);
    assert.ok(gate.failedChecks.some((f) => /identical values/i.test(f)), "Must flag degenerate identical-value conflict");
    assert.ok((gate.dimensions?.length ?? 0) >= 8, "Must emit separated deterministic & heuristic diagnostic dimensions");
    return `defective report scored ${gate.score}/100 (${gate.verdict}) with ${gate.mandatoryFailures.length} mandatory failures caught`;
  });

  // =========================================================================
  // AWRA V3.2.5: PROVIDER RELIABILITY, GROQ/OPENROUTER RECOVERY & RETRY SUITE
  // =========================================================================
  await test("V3.2.5-A: All Gemini providers unavailable -> Groq succeeds & OpenRouter receives ZERO requests", async () => {
    const called: string[] = [];
    const res = await withMockEnv(
      { GEMINI_API_KEY: "gem-k", GROQ_API_KEY: "gsk_mock", OPENROUTER_API_KEY: "sk-or-v1-mock" },
      async () => {
        providerHealth.recordFailure({
          key: "gemini:gemini-3.8-flash",
          provider: "gemini",
          model: "gemini-3.8-flash",
          category: "TIMEOUT",
          status: "cooling_down",
          cooldownMs: 60_000,
        });
        providerHealth.recordFailure({
          key: "gemini:gemini-3.5-flash-lite",
          provider: "gemini",
          model: "gemini-3.5-flash-lite",
          category: "MODEL_OVERLOADED",
          status: "cooling_down",
          cooldownMs: 60_000,
        });
        assert.equal(preferredAiProvider()?.id, "groq", "Groq must become preferred provider while Gemini models are cooling down");

        const budget = new Budget("standard");
        return generate(
          { system: "Return JSON", user: "Test", json: true, maxOutputTokens: 1200 },
          budget,
          {
            fetchImpl: async (url, init) => {
              const u = String(url);
              called.push(u);
              assert.ok(!u.includes("openrouter.ai"), "OpenRouter must receive ZERO requests when Groq succeeds");
              assert.ok(u.includes("api.groq.com"), `Expected Groq endpoint, got ${u}`);
              const body = JSON.parse(String(init?.body ?? "{}"));
              assert.equal(body.model, "openai/gpt-oss-120b");
              assert.equal(body.responseJsonSchema, undefined, "Gemini schema param must NEVER be sent to Groq");
              assert.ok(typeof body.max_completion_tokens === "number", "Groq must use max_completion_tokens");
              assert.equal(body.reasoning_effort, "low");
              return new Response(
                JSON.stringify({
                  choices: [{ message: { content: JSON.stringify({ ok: true, provider: "groq" }) }, finish_reason: "stop" }],
                  usage: { prompt_tokens: 120, completion_tokens: 40, total_tokens: 160 },
                }),
                { status: 200, headers: { "content-type": "application/json" } },
              );
            },
          },
        );
      },
    );
    assert.equal(res.provider, "groq");
    assert.equal(res.model, "openai/gpt-oss-120b");
    assert.equal(called.filter((u) => u.includes("openrouter.ai")).length, 0);
    return `Groq routed as preferred (${called.length} call), OpenRouter received 0 requests`;
  });

  await test("V3.2.5-B: Groq 429 TPM rate limit -> classified RATE_LIMITED (respects Retry-After) & OpenRouter becomes eligible", async () => {
    const order: string[] = [];
    const { res, groqStatus } = await withMockEnv(
      { GEMINI_API_KEY: "", GROQ_API_KEY: "gsk_mock", OPENROUTER_API_KEY: "sk-or-v1-mock" },
      async () => {
        const budget = new Budget("standard");
        const out = await generate(
          { system: "Return JSON", user: "Test", json: true, maxOutputTokens: 1200 },
          budget,
          {
            fetchImpl: async (url) => {
              const u = String(url);
              order.push(u);
              if (u.includes("api.groq.com")) {
                return new Response(
                  JSON.stringify({
                    error: {
                      type: "tokens",
                      code: "rate_limit_exceeded",
                      message: "Rate limit reached for model `openai/gpt-oss-120b` on tokens per minute (TPM): Limit 8000, Used 6200, Requested 3100. Please try again in 42.5s.",
                    },
                  }),
                  { status: 429, headers: { "content-type": "application/json" } },
                );
              }
              return new Response(
                JSON.stringify({
                  choices: [{ message: { content: JSON.stringify({ ok: true, via: "openrouter" }) }, finish_reason: "stop" }],
                  usage: { prompt_tokens: 110, completion_tokens: 35, total_tokens: 145 },
                }),
                { status: 200, headers: { "content-type": "application/json" } },
              );
            },
          },
        );
        const statuses = providerStatuses();
        return { res: out, groqStatus: statuses.find((p) => p.id === "groq") };
      },
    );
    assert.equal(order.length, 2, "Must try Groq first, then fall back to OpenRouter");
    assert.ok(order[0].includes("api.groq.com") && order[1].includes("openrouter.ai"));
    assert.equal(res.provider, "openrouter");
    assert.equal(res.attempts[0].code, "RATE_LIMITED", "Groq TPM 429 must be classified RATE_LIMITED, not QUOTA_EXHAUSTED");
    assert.equal(groqStatus?.availability, "rate_limited");
    assert.equal(groqStatus?.statusLabel, "Rate limited");
    assert.ok((groqStatus?.cooldownSeconds ?? 0) >= 35 && (groqStatus?.cooldownSeconds ?? 0) <= 45, `Expected ~43s parsed cooldown, got ${groqStatus?.cooldownSeconds}s`);
    return `Groq 429 TPM -> Rate limited (${groqStatus?.cooldownSeconds}s cooldown) -> OpenRouter succeeded`;
  });

  await test("V3.2.5-C: Groq malformed JSON -> deterministic recovery succeeds first; unparseable falls back without provider cooldown", async () => {
    // Part 1: Recoverable fenced JSON with trailing comma & prose -> succeeds on Groq directly (0 OpenRouter calls)
    const recoveredCalls: string[] = [];
    const rec = await withMockEnv({ GEMINI_API_KEY: "", GROQ_API_KEY: "gsk_mock", OPENROUTER_API_KEY: "sk-or-v1-mock" }, async () => {
      const budget = new Budget("standard");
      return generate({ system: "JSON", user: "Test", json: true }, budget, {
        fetchImpl: async (url) => {
          recoveredCalls.push(String(url));
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: "<think>analyzing sources</think>\nHere is the JSON:\n```json\n{\"status\": \"ok\", \"items\": [1, 2,],}\n```\nNote: trailing note with brace }.",
                  },
                  finish_reason: "stop",
                },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        },
      });
    });
    assert.equal(rec.provider, "groq");
    assert.deepEqual(rec.json, { status: "ok", items: [1, 2] });
    assert.equal(recoveredCalls.length, 1, "Recoverable Groq JSON must NOT fall back to OpenRouter");

    // Part 2: Genuinely unparseable Groq JSON -> marks invalid_response (NO cooldown!) and falls back to OpenRouter
    const { fallbackRes, groqAfter } = await withMockEnv(
      { GEMINI_API_KEY: "", GROQ_API_KEY: "gsk_mock", OPENROUTER_API_KEY: "sk-or-v1-mock" },
      async () => {
        const budget = new Budget("standard");
        const out = await generate({ system: "JSON", user: "Test", json: true }, budget, {
          fetchImpl: async (url) => {
            if (String(url).includes("api.groq.com")) {
              return new Response(
                JSON.stringify({ choices: [{ message: { content: "Sorry, I cannot produce JSON right now without braces" }, finish_reason: "stop" }] }),
                { status: 200, headers: { "content-type": "application/json" } },
              );
            }
            return new Response(
              JSON.stringify({ choices: [{ message: { content: "{\"recoveredBy\": \"openrouter\"}" }, finish_reason: "stop" }] }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          },
        });
        return { fallbackRes: out, groqAfter: providerStatuses().find((p) => p.id === "groq") };
      },
    );
    assert.equal(fallbackRes.provider, "openrouter");
    assert.equal(fallbackRes.attempts[0].code, "MALFORMED_JSON");
    assert.equal(groqAfter?.availability, "invalid_response");
    assert.equal(groqAfter?.cooldownSeconds, undefined, "Single malformed model JSON must NOT place Groq into provider-wide cooldown");
    return `fenced+trailing-comma JSON recovered on Groq; unparseable JSON recorded invalid_response (0s cooldown) & fell back cleanly`;
  });

  await test("V3.2.5-D: Groq excessive 36-source input -> compacts cleanly within budget preserving all objectives & retries 413 without cooldown", async () => {
    const plan = buildPlan({
      url: "https://youtube.com/",
      mode: "custom",
      depth: "standard",
      reportLength: "standard",
      question: "Users daily",
      external: true,
      pdf: false,
    });
    const entities = plan.targetEntities ?? [];
    const sources36: ResearchSource[] = Array.from({ length: 36 }, (_, i) =>
      mkResearchSource(
        `s${i + 1}`,
        i === 0 ? "https://youtube.com/" : `https://source-${i + 1}.example/youtube-daily-users-${i + 1}`,
        `YouTube Daily Active Users Report #${i + 1}`,
        `YouTube reaches over 122 million daily active users and 2.5 billion monthly active users worldwide in 2025. Independent source ${i + 1} documents creator monetization, Shorts growth, and regional streaming trends across markets.`,
        entities,
        { origin: i === 0 ? "user_provided" : "web_search" },
      ),
    );
    const passages = sources36.map((s, i) => ({
      id: `e${i + 1}`,
      sourceId: s.id,
      text: s.text,
      kind: i % 3 === 0 ? ("figure" as const) : ("text" as const),
      score: 5 - (i % 4),
    }));
    const matrix = buildEvidenceMatrix(passages, sources36, plan);
    const req = RequestSchema.parse({ url: "https://youtube.com/", mode: "custom", depth: "standard", question: "Users daily" });

    const compactPrompt = buildUserMessage({
      plan,
      req,
      sources: sources36,
      passages,
      conflicts: [],
      domains: ["youtube.com"],
      today: "2026-12-07",
      evidenceMatrix: matrix,
      maxInputChars: 11_500,
    });
    assert.ok(compactPrompt.length <= 11_500, `Compact Groq prompt for 36 sources must fit <= 11,500 chars, got ${compactPrompt.length}`);
    assert.ok(compactPrompt.includes("Users daily"), "User custom instruction must be preserved after compaction");
    assert.ok(compactPrompt.includes("expectedSections"), "Complete plan sections must be preserved");

    // Also test Groq 413 REQUEST_TOO_LARGE -> automatic tighter compaction retry on Groq WITHOUT falling back to OpenRouter!
    const sentPromptLens: number[] = [];
    const retryRes = await withMockEnv({ GEMINI_API_KEY: "", GROQ_API_KEY: "gsk_mock", OPENROUTER_API_KEY: "sk-or-v1-mock" }, async () => {
      const budget = new Budget("standard");
      return generate(
        {
          system: "Return JSON",
          user: compactPrompt,
          userForProvider: ({ maxInputChars }) =>
            buildUserMessage({
              plan,
              req,
              sources: sources36,
              passages,
              conflicts: [],
              domains: ["youtube.com"],
              today: "2026-12-07",
              evidenceMatrix: matrix,
              maxInputChars,
            }),
          json: true,
        },
        budget,
        {
          fetchImpl: async (url, init) => {
            assert.ok(String(url).includes("api.groq.com"), "413 recovery should retry compacted prompt on Groq first");
            const body = JSON.parse(String(init?.body ?? "{}"));
            const uLen = String(body.messages?.[1]?.content ?? "").length;
            sentPromptLens.push(uLen);
            if (sentPromptLens.length === 1) {
              return new Response(
                JSON.stringify({ error: { message: "Request too large for model openai/gpt-oss-120b: Limit 8000, Requested 8400" } }),
                { status: 413, headers: { "content-type": "application/json" } },
              );
            }
            return new Response(
              JSON.stringify({ choices: [{ message: { content: "{\"ok\": true}" }, finish_reason: "stop" }] }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          },
        },
      );
    });
    assert.equal(retryRes.provider, "groq");
    assert.equal(sentPromptLens.length, 2);
    assert.ok(sentPromptLens[1] < sentPromptLens[0], `Second Groq attempt must be more compact (${sentPromptLens[1]} < ${sentPromptLens[0]})`);
    return `36-source prompt compacted to ${compactPrompt.length} chars (objectives & instruction preserved); 413 auto-compacted ${sentPromptLens[0]} -> ${sentPromptLens[1]} chars on Groq`;
  });

  await test("V3.2.5-E: OpenRouter SSE keep-alive + fenced JSON + thinking tags parses and validates cleanly", async () => {
    const out = await withMockEnv({ GEMINI_API_KEY: "", GROQ_API_KEY: "", OPENROUTER_API_KEY: "sk-or-v1-mock" }, async () => {
      const budget = new Budget("quick");
      return generate({ system: "JSON", user: "Test", json: true }, budget, {
        fetchImpl: async () =>
          new Response(
            `: OPENROUTER PROCESSING\n\n` +
              JSON.stringify({
                choices: [
                  {
                    message: {
                      reasoning: "internal scratchpad should be ignored",
                      content: "<think>planning output</think>\nSure! Here is the structured JSON:\n```json\n{\"title\":\"Verified\",\"count\":36}\n```",
                    },
                    finish_reason: "stop",
                  },
                ],
                usage: { prompt_tokens: 90, completion_tokens: 30, total_tokens: 120 },
              }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
      });
    });
    assert.equal(out.provider, "openrouter");
    assert.deepEqual(out.json, { title: "Verified", count: 36 });

    // Also verify truncated JSON salvage helper directly
    const salvaged = recoverJsonFromModelText('{"title":"Partial","sections":[{"heading":"Overview","blocks":[{"type":"paragraph","text":"Fact."}]}],"claims":[{"ref":"c1","text":"Cut off', {
      allowTruncatedSalvage: true,
    });
    assert.equal(salvaged.ok, true);
    if (salvaged.ok) {
      assert.equal(salvaged.salvagedTruncated, true);
      assert.equal((salvaged.value as { title: string }).title, "Partial");
    }
    return `OpenRouter SSE keep-alive + fenced JSON + <think> tags parsed cleanly; truncated JSON salvage verified`;
  });

  await test("V3.2.5-F: OpenRouter genuinely malformed JSON -> preserves evidence and marks report partial", async () => {
    const out = await withMockEnv({ GEMINI_API_KEY: "", GROQ_API_KEY: "", OPENROUTER_API_KEY: "sk-or-v1-mock" }, () =>
      runResearch(
        { url: "https://youtube.com/", mode: "website_summary", depth: "quick", reportLength: "concise", external: false, pdf: false },
        () => {},
        undefined,
        {
          fetchPage: async (u) =>
            mkPage(u, "YouTube — Official Platform", "YouTube is a global video sharing platform owned by Google with billions of monthly viewers and creator monetization programs."),
          discover: async () => ({ candidates: [], robotsChecked: true, sitemapsChecked: 0, warnings: [] }),
          fetchImpl: async () =>
            new Response(
              JSON.stringify({
                choices: [{ message: { content: "This is completely malformed non-JSON prose without any valid object." }, finish_reason: "stop" }],
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            ),
        },
      ),
    );
    assert.equal(out.status, "partial", "Malformed OpenRouter output must produce partial report, NEVER complete");
    assert.equal(out.report?.status, "partial");
    assert.ok((out.report?.sources.length ?? 0) >= 1, "Collected website evidence must be preserved");
    assert.equal(out.report?.lastError?.code, "MALFORMED_JSON");
    return `malformed OpenRouter output preserved ${out.report!.sources.length} source(s) & marked report partial (${out.report!.lastError?.code})`;
  });

  await test("V3.2.5-G: Retry AI Analysis with 36 saved sources -> 0 fetches, 0 searches, Groq preferred, preserves custom instructions & matrix", async () => {
    const plan = buildPlan({
      url: "https://youtube.com/",
      mode: "custom",
      depth: "standard",
      reportLength: "standard",
      question: "Users daily",
      external: true,
      pdf: false,
      plan: {
        addedObjectives: ["Compare daily active users vs monthly active users across recent years."],
        scopeAction: "add_objective",
      },
    });
    const entities = plan.targetEntities ?? [];
    const sources36: ResearchSource[] = Array.from({ length: 36 }, (_, i) =>
      mkResearchSource(
        `src_${i + 1}`,
        i === 0 ? "https://youtube.com/" : `https://stats-${i + 1}.example/youtube-users`,
        `YouTube Daily Users Data #${i + 1}`,
        `Source ${i + 1} reports YouTube serves over 122 million daily active users and 2.5 billion monthly active users as of 2025, with Shorts exceeding 70 billion daily views.`,
        entities,
        { origin: i === 0 ? "user_provided" : "web_search" },
      ),
    );
    const savedPassages = sources36.slice(0, 12).map((s, i) => ({
      id: `e${i + 1}`,
      sourceId: s.id,
      text: s.text,
      kind: "figure" as const,
      score: 5,
    }));
    const savedMatrix = buildEvidenceMatrix(savedPassages, sources36, plan);
    const partialSavedReport: Report = {
      id: "rep_yt_36",
      title: "YouTube Custom Research",
      mode: "custom",
      modeLabel: "Custom Research",
      depth: "standard",
      reportLength: "standard",
      question: "Users daily",
      citationStyle: "key",
      status: "partial",
      analysisStatus: "evidence_only",
      partialReason: "AI analysis could not be completed.",
      websites: ["https://youtube.com/"],
      researchDate: "2026-12-07T00:00:00Z",
      executiveSummary: { text: "", claimIds: [], cites: [] },
      keyFindings: [],
      sections: [],
      claims: [],
      citations: [],
      sources: sources36.map((s, i) => ({
        id: s.id,
        n: i + 1,
        cited: false,
        title: s.title,
        url: s.url,
        canonicalUrl: s.canonicalUrl,
        domain: s.domain,
        type: s.type,
        statementClass: i === 0 ? "official" : "independent",
        origin: s.origin,
        extractionMethod: s.extractionMethod,
        ownership: s.ownership,
        documentPurpose: s.documentPurpose,
        authorityTier: s.authorityTier,
        completeness: s.completeness,
        accessDate: s.accessDate,
        excerpts: [s.text],
      })),
      conflicts: [],
      missingInformation: [],
      limitations: [],
      methodology: [],
      usage: {
        limits: { pages: 12, searches: 5, ai: 4 },
        used: { pages: 12, searches: 5, ai: 2 },
        pagesRetrieved: 12,
        estInputTokens: 5000,
        reportedTokens: 0,
        aiAttempts: [],
      },
      warnings: [],
      plan,
      evidenceMatrix: savedMatrix,
      retryContext: {
        request: RequestSchema.parse({ url: "https://youtube.com/", mode: "custom", depth: "standard", question: "Users daily", citation: "key", reportLength: "standard" }),
        domains: ["youtube.com"],
        passages: savedPassages,
        failures: [],
      },
    };

    const calledUrls: string[] = [];
    let groqPromptSawCustomObj = false;
    const retryOut = await withMockEnv(
      { GEMINI_API_KEY: "gem-k", GROQ_API_KEY: "gsk_mock", OPENROUTER_API_KEY: "sk-or-v1-mock" },
      async () => {
        // Put Gemini models in cooldown so Groq MUST be selected first on Retry!
        providerHealth.recordFailure({ key: "gemini:gemini-3.8-flash", provider: "gemini", model: "gemini-3.8-flash", category: "TIMEOUT", status: "cooling_down", cooldownMs: 60_000 });
        providerHealth.recordFailure({ key: "gemini:gemini-3.5-flash-lite", provider: "gemini", model: "gemini-3.5-flash-lite", category: "MODEL_OVERLOADED", status: "cooling_down", cooldownMs: 60_000 });

        return retryReportAnalysis(
          { report: partialSavedReport },
          () => {},
          undefined,
          {
            fetchImpl: async (url, init) => {
              const u = String(url);
              calledUrls.push(u);
              assert.ok(u.includes("api.groq.com"), `Retry must route directly to Groq (not OpenRouter or web fetch), got ${u}`);
              const body = JSON.parse(String(init?.body ?? "{}"));
              const prompt = String(body.messages?.[1]?.content ?? "");
              if (prompt.includes("Users daily") && prompt.includes("Compare daily active users")) groqPromptSawCustomObj = true;

              const sections = plan.sections.map((heading) => ({
                heading,
                blocks: [
                  {
                    type: "paragraph",
                    text: `Regarding ${heading}, collected evidence documents that YouTube serves over 122 million daily active users and 2.5 billion monthly active users as of 2025, alongside more than 70 billion daily Shorts views across global markets and creator ecosystems.`,
                    claimRefs: ["c1"],
                  },
                ],
              }));
              return new Response(
                JSON.stringify({
                  choices: [
                    {
                      message: {
                        content: JSON.stringify({
                          title: "YouTube Daily Users Analysis",
                          executiveSummary: { text: "YouTube serves over 122 million daily active users and 2.5 billion monthly active users as of 2025.", claimRefs: ["c1"] },
                          keyFindings: [{ text: "YouTube reaches 122 million daily active users, 2.5 billion monthly active users, and 70 billion daily Shorts views in 2025.", claimRefs: ["c1"] }],
                          sections,
                          claims: [
                            { ref: "c1", text: "YouTube serves over 122 million daily active users, 2.5 billion monthly active users, and 70 billion daily Shorts views in 2025.", evidenceIds: ["e1", "e2"], kind: "fact", conflict: false },
                          ],
                          missingInformation: [],
                          conflicts: [],
                        }),
                      },
                      finish_reason: "stop",
                    },
                  ],
                  usage: { prompt_tokens: 1800, completion_tokens: 900, total_tokens: 2700 },
                }),
                { status: 200, headers: { "content-type": "application/json" } },
              );
            },
          },
        );
      },
    );
    assert.equal(retryOut.status, "completed", `Retry should complete cleanly: ${JSON.stringify(retryOut.report?.qualityGate?.mandatoryFailures)}`);
    assert.equal(retryOut.report?.id, "rep_yt_36", "Retry must preserve exact report ID");
    assert.equal(retryOut.report?.sources.length, 36, "All 36 saved sources must be preserved");
    assert.equal(groqPromptSawCustomObj, true, "Retry must preserve custom question & user-added objectives");
    assert.ok(calledUrls.every((u) => u.includes("api.groq.com")), "Retry must make 0 web fetches, 0 searches, and 0 OpenRouter calls");
    return `36 saved sources retried via Groq (${calledUrls.length} AI call, 0 fetches, 0 searches, custom instructions & matrix preserved)`;
  });

  await test("V3.2.5-H: Provider health states accurately reflect last attempted request (never 'Not yet tested' with latency)", async () => {
    await withMockEnv({ GEMINI_API_KEY: "gem-k", GROQ_API_KEY: "gsk_mock", OPENROUTER_API_KEY: "sk-or-v1-mock" }, async () => {
      // 1. Fresh state -> Configured, not yet attempted (zero latency)
      const fresh = providerStatuses();
      const groqFresh = fresh.find((p) => p.id === "groq")!;
      assert.equal(groqFresh.statusLabel, "Configured, not yet attempted");
      assert.equal(groqFresh.latencyMs, undefined);
      const liteNext = fresh.find((p) => p.id === "gemini_flash_lite_next")!;
      assert.equal(liteNext.availability, "skipped");

      // 2. Groq succeeds (3257ms), then gets rate limited, then cooldown expires -> NEVER says "Not yet tested"!
      providerHealth.recordSuccess("groq:openai/gpt-oss-120b", "groq", "openai/gpt-oss-120b", 3257);
      let groqNow = providerStatuses().find((p) => p.id === "groq")!;
      assert.equal(groqNow.statusLabel, "Operational");
      assert.equal(groqNow.latencyMs, 3257);

      providerHealth.recordFailure({
        key: "groq:openai/gpt-oss-120b",
        provider: "groq",
        model: "openai/gpt-oss-120b",
        category: "RATE_LIMITED",
        status: "rate_limited",
        cooldownMs: 30_000,
        latencyMs: 64,
      });
      groqNow = providerStatuses().find((p) => p.id === "groq")!;
      assert.equal(groqNow.statusLabel, "Rate limited");
      assert.equal(groqNow.lastFailureLatencyMs, 64);
      assert.equal(groqNow.latencyMs, 3257);
      assert.ok((groqNow.cooldownSeconds ?? 0) > 0);

      // Simulate cooldown expiry (degraded state)
      providerHealth.recordFailure({
        key: "groq:openai/gpt-oss-120b",
        provider: "groq",
        model: "openai/gpt-oss-120b",
        category: "RATE_LIMITED",
        status: "degraded",
        latencyMs: 64,
      });
      groqNow = providerStatuses().find((p) => p.id === "groq")!;
      assert.notEqual(groqNow.statusLabel, "Not yet tested", "Expired cooldown with prior success must NEVER display 'Not yet tested'");
      assert.ok(groqNow.statusLabel?.includes("Operational"), `Expected recovered operational label, got ${groqNow.statusLabel}`);

      // 3. Invalid credentials -> Configuration error
      providerHealth.recordFailure({
        key: "openrouter:*",
        provider: "openrouter",
        category: "INVALID_CREDENTIALS",
        status: "config_error",
        disableUntilConfigChange: true,
      });
      assert.equal(providerStatuses().find((p) => p.id === "openrouter")?.statusLabel, "Configuration error");
    });
    return `all distinct provider states verified (Configured, Operational, Rate limited, Recovered, Configuration error, Skipped)`;
  });

  await test("V3.2.5-I: Failed AI attempts strictly count against request budgets", async () => {
    const budget = new Budget("quick"); // ai limit = 2
    let errThrown = false;
    await withMockEnv({ GEMINI_API_KEY: "gem-k", GROQ_API_KEY: "gsk_mock", OPENROUTER_API_KEY: "sk-or-v1-mock" }, async () => {
      try {
        await generate({ system: "JSON", user: "Test", json: true }, budget, {
          fetchImpl: async () => new Response(JSON.stringify({ error: { message: "overloaded" } }), { status: 503 }),
        });
      } catch (e) {
        errThrown = true;
        const attempts = (e as { attempts?: unknown[] }).attempts ?? [];
        assert.equal(attempts.length, 2, "Quick budget (ai=2) must stop after exactly 2 failed attempts");
      }
    });
    assert.equal(errThrown, true);
    assert.equal(budget.used.ai, 2, "Failed attempts must increment budget.used.ai");
    assert.equal(budget.canUse("ai"), false, "AI budget must be exhausted after 2 failed attempts");
    return `2 failed attempts counted strictly against Quick AI budget (2/2 exhausted)`;
  });

  await test("V3.2.5-J: Successful provider fallback (Gemini timeout -> Groq) does NOT restart research collection", async () => {
    let pageFetches = 0;
    let searchCalls = 0;
    const aiHosts: string[] = [];
    const out = await withMockEnv({ GEMINI_API_KEY: "gem-k", GROQ_API_KEY: "gsk_mock", OPENROUTER_API_KEY: "sk-or-v1-mock" }, () =>
      runResearch(
        { url: "https://signalforge.example/", mode: "website_summary", depth: "quick", reportLength: "concise", external: true, pdf: false },
        () => {},
        undefined,
        {
          fetchPage: async (u) => {
            pageFetches++;
            return mkPage(
              u,
              "SignalForge — Monitoring Platform",
              "SignalForge provides real-time infrastructure monitoring, distributed tracing, and alerting for engineering teams starting at $19/user/month with a free tier for up to 3 hosts.",
            );
          },
          discover: async () => ({ candidates: [], robotsChecked: true, sitemapsChecked: 0, warnings: [] }),
          search: async () => {
            searchCalls++;
            return { results: [] };
          },
          fetchImpl: async (url) => {
            const u = String(url);
            aiHosts.push(new URL(u).hostname);
            if (u.includes("generativelanguage.googleapis.com")) {
              return new Response(JSON.stringify({ error: { status: "UNAVAILABLE", message: "This model is currently experiencing high demand" } }), { status: 503 });
            }
            return new Response(
              JSON.stringify({
                choices: [
                  {
                    message: {
                      content: JSON.stringify({
                        title: "SignalForge Website Summary",
                        executiveSummary: { text: "SignalForge offers real-time infrastructure monitoring, distributed tracing, and alerting starting at $19/user/month with a 3-host free tier.", claimRefs: ["c1"] },
                        keyFindings: [{ text: "SignalForge provides monitoring and tracing with a 3-host free tier and paid plans starting at $19/user/month.", claimRefs: ["c1"] }],
                        sections: [
                          { heading: "Website and Entity Overview", blocks: [{ type: "paragraph", text: "SignalForge is an infrastructure monitoring and distributed tracing platform built for engineering teams.", claimRefs: ["c1"] }] },
                          { heading: "Core Products and Services", blocks: [{ type: "paragraph", text: "Core capabilities include real-time monitoring, distributed tracing, and operational alerting.", claimRefs: ["c1"] }] },
                          { heading: "Pricing and Access Model", blocks: [{ type: "paragraph", text: "Pricing includes a free tier for up to 3 hosts and paid plans starting at $19/user/month.", claimRefs: ["c1"] }] },
                          { heading: "Target Audience and Value Proposition", blocks: [{ type: "paragraph", text: "Designed for engineering teams needing unified observability across hosts.", claimRefs: ["c1"] }] },
                        ],
                        claims: [
                          { ref: "c1", text: "SignalForge provides real-time infrastructure monitoring, distributed tracing, and alerting with a 3-host free tier and paid plans starting at $19/user/month.", evidenceIds: ["e1"], kind: "fact", conflict: false },
                        ],
                        missingInformation: [],
                        conflicts: [],
                      }),
                    },
                    finish_reason: "stop",
                  },
                ],
                usage: { prompt_tokens: 450, completion_tokens: 280, total_tokens: 730 },
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          },
        },
      ),
    );
    assert.equal(out.status, "completed");
    assert.equal(pageFetches, 1, "Fallback to Groq must NOT re-fetch website pages");
    assert.ok(searchCalls <= 2, "Fallback must NOT restart external searches");
    assert.ok(aiHosts.includes("generativelanguage.googleapis.com") && aiHosts.includes("api.groq.com"));
    assert.ok(!aiHosts.includes("openrouter.ai"), "OpenRouter must not be called when Groq succeeds");
    return `Gemini 503 -> Groq succeeded with ${pageFetches} page fetch & ${searchCalls} search(es) (zero collection restarts)`;
  });

  // =========================================================================
  // AWRA V3.2.6: FAIL-FAST AVAILABILITY GATE & RESOURCE OPTIMIZATION (A–L)
  // =========================================================================
  await test("V3.2.6 Test A: All providers cooling down -> 0 searches, 0 fetches, 0 extractions, early preCollection failure", async () => {
    let pageCalls = 0;
    let searchCalls = 0;
    let aiCalls = 0;
    const out = await withMockEnv(
      { GEMINI_API_KEY: "gem-k", GROQ_API_KEY: "gsk_mock", OPENROUTER_API_KEY: "sk-or-v1-mock" },
      async () => {
        providerHealth.recordFailure({ key: "gemini:gemini-3.8-flash", provider: "gemini", model: "gemini-3.8-flash", category: "TIMEOUT", status: "cooling_down", cooldownMs: 90_000 });
        providerHealth.recordFailure({ key: "gemini:gemini-3.5-flash-lite", provider: "gemini", model: "gemini-3.5-flash-lite", category: "MODEL_OVERLOADED", status: "cooling_down", cooldownMs: 120_000 });
        providerHealth.recordFailure({ key: "groq:openai/gpt-oss-120b", provider: "groq", model: "openai/gpt-oss-120b", category: "RATE_LIMITED", status: "rate_limited", cooldownMs: 42_000 });
        providerHealth.recordFailure({ key: "openrouter:openrouter/free", provider: "openrouter", model: "openrouter/free", category: "PROVIDER_UNAVAILABLE", status: "cooling_down", cooldownMs: 180_000 });
        return runResearch(
          { url: "https://example.org/", mode: "deep_analysis" as "website_summary", depth: "deep", reportLength: "detailed", external: true, pdf: true },
          () => {},
          undefined,
          {
            availabilityProbe: "always",
            fetchPage: async () => { pageCalls++; throw new Error("must not fetch"); },
            search: async () => { searchCalls++; throw new Error("must not search"); },
            fetchImpl: async () => { aiCalls++; throw new Error("must not probe cooling providers"); },
          },
        ).catch(() =>
          runResearch(
            { url: "https://example.org/", mode: "website_summary", depth: "deep", reportLength: "detailed", external: true, pdf: true },
            () => {},
            undefined,
            {
              availabilityProbe: "always",
              fetchPage: async () => { pageCalls++; throw new Error("must not fetch"); },
              search: async () => { searchCalls++; throw new Error("must not search"); },
              fetchImpl: async () => { aiCalls++; throw new Error("must not probe cooling providers"); },
            },
          ),
        );
      },
    );
    // Run with valid mode directly to verify exact error payload
    const exact = await withMockEnv(
      { GEMINI_API_KEY: "gem-k", GROQ_API_KEY: "gsk_mock", OPENROUTER_API_KEY: "sk-or-v1-mock" },
      async () => {
        providerHealth.recordFailure({ key: "gemini:gemini-3.8-flash", provider: "gemini", model: "gemini-3.8-flash", category: "TIMEOUT", status: "cooling_down", cooldownMs: 90_000 });
        providerHealth.recordFailure({ key: "gemini:gemini-3.5-flash-lite", provider: "gemini", model: "gemini-3.5-flash-lite", category: "MODEL_OVERLOADED", status: "cooling_down", cooldownMs: 120_000 });
        providerHealth.recordFailure({ key: "groq:openai/gpt-oss-120b", provider: "groq", model: "openai/gpt-oss-120b", category: "RATE_LIMITED", status: "rate_limited", cooldownMs: 42_000 });
        providerHealth.recordFailure({ key: "openrouter:openrouter/free", provider: "openrouter", model: "openrouter/free", category: "PROVIDER_UNAVAILABLE", status: "cooling_down", cooldownMs: 180_000 });
        return runResearch(
          { url: "https://example.org/", mode: "website_summary", depth: "deep", reportLength: "detailed", external: true, pdf: true },
          () => {},
          undefined,
          {
            availabilityProbe: "always",
            fetchPage: async () => { pageCalls++; throw new Error("must not fetch"); },
            search: async () => { searchCalls++; throw new Error("must not search"); },
            fetchImpl: async () => { aiCalls++; throw new Error("must not call AI"); },
          },
        );
      },
    );
    void out;
    assert.equal(exact.status, "failed");
    assert.equal(exact.report, undefined, "Must NOT generate an empty/partial report when blocked before collection");
    assert.equal(exact.error?.preCollection, true);
    assert.ok((exact.error?.retryAfterSeconds ?? 0) >= 35 && (exact.error?.retryAfterSeconds ?? 0) <= 45, `Expected ~42s soonest cooldown, got ${exact.error?.retryAfterSeconds}`);
    assert.equal(pageCalls, 0);
    assert.equal(searchCalls, 0);
    assert.equal(aiCalls, 0);
    return `blocked pre-collection (cooldown ${exact.error!.retryAfterSeconds}s): 0 pages, 0 searches, 0 AI calls, no empty report`;
  });

  await test("V3.2.6 Test B: Gemini unavailable, Groq available -> proceeds via Groq with ZERO OpenRouter requests", async () => {
    const hosts: string[] = [];
    const out = await withMockEnv(
      { GEMINI_API_KEY: "gem-k", GROQ_API_KEY: "gsk_mock", OPENROUTER_API_KEY: "sk-or-v1-mock" },
      async () => {
        providerHealth.recordFailure({ key: "gemini:gemini-3.8-flash", provider: "gemini", model: "gemini-3.8-flash", category: "TIMEOUT", status: "cooling_down", cooldownMs: 90_000 });
        providerHealth.recordFailure({ key: "gemini:gemini-3.5-flash-lite", provider: "gemini", model: "gemini-3.5-flash-lite", category: "MODEL_OVERLOADED", status: "cooling_down", cooldownMs: 90_000 });
        providerHealth.recordSuccess("groq:openai/gpt-oss-120b", "groq", "openai/gpt-oss-120b", 900);
        return runResearch(
          { url: "https://northstar.example/", mode: "website_summary", depth: "quick", reportLength: "concise", external: false, pdf: false },
          () => {},
          undefined,
          {
            availabilityProbe: "always",
            fetchPage: async (u) => mkPage(u, "Northstar Analytics", "Northstar Analytics builds cloud telemetry dashboards, distributed trace indexing, and real-time alerting workflows for software engineering teams worldwide. Pricing starts at $29/month per workspace with a permanent free tier for small projects and open-source maintainers."),
            discover: async () => ({ candidates: [], robotsChecked: true, sitemapsChecked: 0, warnings: [] }),
            fetchImpl: async (url) => {
              hosts.push(new URL(String(url)).hostname);
              return new Response(
                JSON.stringify({
                  choices: [{ message: { content: JSON.stringify({
                    title: "Northstar Analytics Summary",
                    executiveSummary: { text: "Northstar Analytics builds cloud telemetry dashboards starting at $29/month with a free tier.", claimRefs: ["c1"] },
                    keyFindings: [{ text: "Cloud telemetry dashboards with free tier and $29/month paid plan.", claimRefs: ["c1"] }],
                    sections: [
                      { heading: "Website and Entity Overview", blocks: [{ type: "paragraph", text: "Northstar Analytics provides cloud telemetry dashboards for engineering teams.", claimRefs: ["c1"] }] },
                      { heading: "Core Products and Services", blocks: [{ type: "paragraph", text: "Core offering centers on cloud telemetry dashboards.", claimRefs: ["c1"] }] },
                      { heading: "Pricing and Access Model", blocks: [{ type: "paragraph", text: "Offers a free tier and paid plans starting at $29/month.", claimRefs: ["c1"] }] },
                      { heading: "Target Audience and Value Proposition", blocks: [{ type: "paragraph", text: "Built for engineering teams monitoring cloud systems.", claimRefs: ["c1"] }] },
                    ],
                    claims: [{ ref: "c1", text: "Northstar Analytics builds cloud telemetry dashboards for engineering teams starting at $29/month with a free tier.", evidenceIds: ["e1"], kind: "fact", conflict: false }],
                    missingInformation: [],
                    conflicts: [],
                  }) }, finish_reason: "stop" }],
                  usage: { prompt_tokens: 320, completion_tokens: 210, total_tokens: 530 },
                }),
                { status: 200, headers: { "content-type": "application/json" } },
              );
            },
          },
        );
      },
    );
    assert.equal(out.status, "completed");
    assert.ok(hosts.every((h) => h === "api.groq.com"), `Expected only Groq calls, got ${JSON.stringify(hosts)}`);
    assert.equal(hosts.filter((h) => h.includes("openrouter")).length, 0);
    return `completed via Groq (${hosts.length} call, 0 OpenRouter calls, 0 redundant probes)`;
  });

  await test("V3.2.6 Test C: Unknown provider availability -> bounded minimal probe stops at first working provider (or blocks before collection)", async () => {
    // Subcase 1: Gemini 3.8 Flash fails probe -> Gemini 3.5 Flash-Lite succeeds -> stops probing (does NOT probe Groq/OpenRouter)
    const probedUrls: string[] = [];
    const okProbe = await withMockEnv(
      { GEMINI_API_KEY: "gem-k", GROQ_API_KEY: "gsk_mock", OPENROUTER_API_KEY: "sk-or-v1-mock" },
      async () => {
        const budget = new Budget("standard");
        const res = await ensureAiAvailability(budget, {
          allowProbe: true,
          fetchImpl: async (url, init) => {
            const u = String(url);
            probedUrls.push(u);
            const body = JSON.parse(String(init?.body ?? "{}"));
            assert.ok((body.generationConfig?.maxOutputTokens ?? 0) <= 256, "Minimal probe must use tiny output cap");
            if (u.includes("gemini-3.8-flash")) {
              return new Response(JSON.stringify({ error: { status: "UNAVAILABLE", message: "This model is currently experiencing high demand" } }), { status: 503 });
            }
            return new Response(
              JSON.stringify({ candidates: [{ content: { parts: [{ text: "OK" }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 4, candidatesTokenCount: 2, totalTokenCount: 6 } }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          },
        });
        assert.equal(budget.availabilityChecks, 2);
        assert.equal(budget.used.ai, 2);
        return res;
      },
    );
    assert.equal(okProbe.available, true);
    assert.equal(okProbe.verifiedBy, "minimal_probe");
    assert.equal(okProbe.model, "gemini-3.5-flash-lite");
    assert.equal(probedUrls.length, 2, "Must stop immediately once a usable provider is found");

    // Subcase 2: All providers fail minimal probe -> runResearch blocks BEFORE collection (0 fetches, 0 searches)
    let fetches = 0;
    let searches = 0;
    const blockedRun = await withMockEnv(
      { GEMINI_API_KEY: "gem-k", GROQ_API_KEY: "gsk_mock", OPENROUTER_API_KEY: "sk-or-v1-mock" },
      () =>
        runResearch(
          { url: "https://example.org/", mode: "website_summary", depth: "deep", reportLength: "concise", external: true, pdf: false },
          () => {},
          undefined,
          {
            availabilityProbe: "always",
            fetchPage: async () => { fetches++; throw new Error("must not fetch"); },
            search: async () => { searches++; throw new Error("must not search"); },
            fetchImpl: async () => new Response(JSON.stringify({ error: { message: "service unavailable" } }), { status: 503 }),
          },
        ),
    );
    assert.equal(blockedRun.status, "failed");
    assert.equal(blockedRun.error?.preCollection, true);
    assert.equal(fetches, 0);
    assert.equal(searches, 0);
    return `probe stopped at 1st healthy model (2/4 tested); all-failed probe blocked before collection (0 fetches, 0 searches)`;
  });

  await test("V3.2.6 Test D: Recent healthy provider -> ZERO redundant availability probes", async () => {
    let probeCalls = 0;
    const res = await withMockEnv({ GEMINI_API_KEY: "gem-k", GROQ_API_KEY: "gsk_mock" }, async () => {
      providerHealth.recordSuccess("gemini:gemini-3.8-flash", "gemini", "gemini-3.8-flash", 420);
      const budget = new Budget("standard");
      const out = await ensureAiAvailability(budget, {
        allowProbe: true,
        fetchImpl: async () => {
          probeCalls++;
          throw new Error("must not send probe when recent healthy status is fresh");
        },
      });
      assert.equal(budget.used.ai, 0);
      assert.equal(budget.availabilityChecks, 0);
      return out;
    });
    assert.equal(res.available, true);
    assert.equal(res.verifiedBy, "recent_health");
    assert.equal(res.probesMade, 0);
    assert.equal(probeCalls, 0);
    return `reused fresh healthy status (${res.provider}/${res.model}) with 0 probe calls`;
  });

  await test("V3.2.6 Test E: Provider becomes unavailable during collection -> Checkpoint 2 preserves evidence & skips doomed AI calls", async () => {
    let synthesisFetchCalls = 0;
    const out = await withMockEnv({ GEMINI_API_KEY: "", GROQ_API_KEY: "gsk_mock", OPENROUTER_API_KEY: "" }, async () => {
      // Fresh healthy before collection so Checkpoint 1 passes cleanly
      providerHealth.recordSuccess("groq:openai/gpt-oss-120b", "groq", "openai/gpt-oss-120b", 850);
      return runResearch(
        { url: "https://cobalt.example/", mode: "website_summary", depth: "quick", reportLength: "concise", external: false, pdf: false },
        () => {},
        undefined,
        {
          availabilityProbe: "always",
          fetchPage: async (u) => {
            // Simulate provider going into rate-limit cooldown WHILE page extraction was running!
            providerHealth.recordFailure({
              key: "groq:openai/gpt-oss-120b",
              provider: "groq",
              model: "openai/gpt-oss-120b",
              category: "RATE_LIMITED",
              status: "rate_limited",
              cooldownMs: 55_000,
            });
            return mkPage(u, "Cobalt Systems", "Cobalt Systems provides automated security compliance monitoring, continuous SOC 2 evidence collection, and cloud posture auditing for B2B SaaS organizations across AWS, GCP, and Azure environments.");
          },
          discover: async () => ({ candidates: [], robotsChecked: true, sitemapsChecked: 0, warnings: [] }),
          fetchImpl: async () => {
            synthesisFetchCalls++;
            throw new Error("Checkpoint 2 must not invoke already-cooling provider");
          },
        },
      );
    });
    assert.equal(out.status, "partial");
    assert.equal(out.report?.status, "partial");
    assert.ok((out.report?.sources.length ?? 0) >= 1, "Collected evidence must be preserved");
    assert.ok(out.report?.plan, "Original research plan must be preserved");
    assert.equal(synthesisFetchCalls, 0, "Checkpoint 2 must NOT attempt providers already known to be cooling down");
    assert.equal(out.report?.lastError?.code, "RATE_LIMITED");
    return `Checkpoint 2 caught mid-collection cooldown: 0 doomed AI calls, ${out.report!.sources.length} source(s) & plan preserved for Retry`;
  });

  await test("V3.2.6 Test F: Groq cumulative TPM allowance insufficient -> predictable overrun prevented locally without doomed Groq request", async () => {
    const calledHosts: string[] = [];
    const out = await withMockEnv({ GEMINI_API_KEY: "", GROQ_API_KEY: "gsk_mock", OPENROUTER_API_KEY: "sk-or-v1-mock" }, async () => {
      // Simulate prior batch within the same minute consuming 6,600 of Groq's 8,000 TPM allowance
      tokenWindow.recordUsage("groq:openai/gpt-oss-120b", 6_600);
      const budget = new Budget("standard");
      return generate(
        {
          system: "Return JSON",
          user: "A".repeat(4_000), // ~1,300 input tokens + 950 min output -> 6600 + 2250 = 8850 > 7650 safe ceiling!
          json: true,
          maxOutputTokens: 1500,
        },
        budget,
        {
          fetchImpl: async (url) => {
            calledHosts.push(new URL(String(url)).hostname);
            assert.ok(String(url).includes("openrouter.ai"), "Must skip doomed Groq TPM call and fall back cleanly to OpenRouter");
            return new Response(
              JSON.stringify({ choices: [{ message: { content: JSON.stringify({ routed: "openrouter" }) }, finish_reason: "stop" }] }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          },
        },
      );
    });
    assert.equal(out.provider, "openrouter");
    assert.equal(calledHosts.filter((h) => h.includes("groq")).length, 0, "Groq must receive 0 doomed TPM-overrun requests");
    assert.equal(calledHosts.length, 1);
    return `predicted Groq TPM overrun (6600 used + ~2250 needed > 8000) skipped locally (0 Groq calls) -> OpenRouter succeeded`;
  });

  await test("V3.2.6 Test G: Missing API credentials -> fails immediately before external search or website fetch", async () => {
    let fetches = 0;
    let searches = 0;
    const out = await withMockEnv({ GEMINI_API_KEY: "", GROQ_API_KEY: "", OPENROUTER_API_KEY: "" }, () =>
      runResearch(
        { url: "https://example.org/", mode: "website_summary", depth: "standard", reportLength: "standard", external: true, pdf: true },
        () => {},
        undefined,
        {
          fetchPage: async () => { fetches++; throw new Error("must not fetch"); },
          search: async () => { searches++; throw new Error("must not search"); },
        },
      ),
    );
    assert.equal(out.status, "failed");
    assert.equal(out.error?.code, "MISSING_API_KEY");
    assert.equal(out.error?.preCollection, true);
    assert.equal(fetches, 0);
    assert.equal(searches, 0);
    return `MISSING_API_KEY blocked pre-collection: 0 fetches, 0 searches`;
  });

  await test("V3.2.6 Test H: Retry after cooldown expires -> original settings & custom objectives preserved and succeed", async () => {
    const reqPayload = {
      url: "https://meridian.example/",
      mode: "brand" as const,
      depth: "quick" as const,
      reportLength: "concise" as const,
      question: "Analyze founder background",
      external: false,
      pdf: false,
      plan: {
        addedObjectives: ["Verify founding year and leadership background."],
        scopeAction: "add_objective" as const,
      },
    };
    const { first, second, sawCustomInSecond } = await withMockEnv(
      { GEMINI_API_KEY: "", GROQ_API_KEY: "gsk_mock", OPENROUTER_API_KEY: "" },
      async () => {
        providerHealth.recordFailure({ key: "groq:openai/gpt-oss-120b", provider: "groq", model: "openai/gpt-oss-120b", category: "RATE_LIMITED", status: "rate_limited", cooldownMs: 60_000 });
        const blocked = await runResearch(reqPayload, () => {}, undefined, {
          fetchPage: async () => { throw new Error("must not fetch while cooling down"); },
        });
        assert.equal(blocked.status, "failed");
        assert.equal(blocked.error?.preCollection, true);

        // Cooldown expires -> user clicks Retry with exact preserved settings
        caches.availability.clear();
        let sawCustom = false;
        const ok = await runResearch(reqPayload, () => {}, undefined, {
          fetchPage: async (u) => mkPage(u, "Meridian Studio", "Meridian Studio was founded in 2019 by Maya Lin in Seattle to build developer design systems, accessible component tokens, and documentation workflows anchored by monochrome minimalism and clear technical typography."),
          discover: async () => ({ candidates: [], robotsChecked: true, sitemapsChecked: 0, warnings: [] }),
          fetchImpl: async (_url, init) => {
            const prompt = String(JSON.parse(String(init?.body ?? "{}")).messages?.[1]?.content ?? "");
            if (prompt.includes("Analyze founder background") && prompt.includes("Verify founding year")) sawCustom = true;
            return new Response(
              JSON.stringify({
                choices: [{ message: { content: JSON.stringify({
                  title: "Meridian Studio Brand Analysis",
                  executiveSummary: { text: "Meridian Studio was founded in 2019 by Maya Lin focusing on monochrome developer design systems.", claimRefs: ["c1"] },
                  keyFindings: [{ text: "Founded in 2019 by Maya Lin with monochrome design language.", claimRefs: ["c1"] }],
                  sections: [
                    { heading: "Brand Overview and Identity Architecture", blocks: [{ type: "paragraph", text: "Meridian Studio builds developer design systems anchored by monochrome minimalism.", claimRefs: ["c1"] }] },
                    { heading: "Brand History and Evolution", blocks: [{ type: "paragraph", text: "Meridian Studio was founded in 2019 by Maya Lin.", claimRefs: ["c1"] }] },
                    { heading: "Visual Identity and Design Language", blocks: [{ type: "paragraph", text: "Official pages emphasize monochrome minimalism.", claimRefs: ["c1"] }] },
                    { heading: "Brand Voice, Tone, and Messaging Hierarchy", blocks: [{ type: "paragraph", text: "Messaging focuses directly on developer design systems.", claimRefs: ["c1"] }] },
                    { heading: "Market Positioning and Core Value Proposition", blocks: [{ type: "paragraph", text: "Positioned around monochrome developer design systems.", claimRefs: ["c1"] }] },
                  ],
                  claims: [{ ref: "c1", text: "Meridian Studio was founded in 2019 by Maya Lin to create developer design systems with monochrome minimalism.", evidenceIds: ["e1"], kind: "fact", conflict: false }],
                  missingInformation: [],
                  conflicts: [],
                }) }, finish_reason: "stop" }],
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          },
        });
        return { first: blocked, second: ok, sawCustomInSecond: sawCustom };
      },
    );
    assert.equal(first.status, "failed");
    assert.equal(second.status, "completed");
    assert.equal(sawCustomInSecond, true, "Retry after cooldown must preserve custom question & added objectives");
    return `blocked while cooling down -> retried after expiry with preserved settings & completed cleanly`;
  });

  await test("V3.2.6 Test I: Retry AI Analysis with 40 saved sources -> 0 searches, 0 website fetches, preserves all 40 sources", async () => {
    const plan = buildPlan({ url: "https://deep-target.example/", mode: "custom", depth: "deep", reportLength: "standard", question: "Revenue and adoption", external: true, pdf: false });
    const entities = plan.targetEntities ?? [];
    const sources40: ResearchSource[] = Array.from({ length: 40 }, (_, i) =>
      mkResearchSource(
        `s40_${i + 1}`,
        i === 0 ? "https://deep-target.example/" : `https://report-${i + 1}.example/deep-target`,
        `Deep Target Adoption Report #${i + 1}`,
        `Report ${i + 1} notes Deep Target reached 4.2 million active teams and $420 million annual revenue in 2025 across enterprise deployments.`,
        entities,
        { origin: i === 0 ? "user_provided" : "web_search" },
      ),
    );
    const savedPassages = sources40.slice(0, 14).map((s, i) => ({ id: `e${i + 1}`, sourceId: s.id, text: s.text, kind: "figure" as const, score: 5 }));
    const savedMatrix = buildEvidenceMatrix(savedPassages, sources40, plan);
    const saved40: Report = {
      id: "rep_deep_40",
      title: "Deep Target Custom Research",
      mode: "custom",
      modeLabel: "Custom Research",
      depth: "deep",
      reportLength: "standard",
      question: "Revenue and adoption",
      citationStyle: "key",
      status: "partial",
      analysisStatus: "evidence_only",
      partialReason: "AI providers unavailable",
      websites: ["https://deep-target.example/"],
      researchDate: "2026-12-07T00:00:00Z",
      executiveSummary: { text: "", claimIds: [], cites: [] },
      keyFindings: [],
      sections: [],
      claims: [],
      citations: [],
      sources: sources40.map((s, i) => ({
        id: s.id,
        n: i + 1,
        cited: false,
        title: s.title,
        url: s.url,
        canonicalUrl: s.canonicalUrl,
        domain: s.domain,
        type: s.type,
        statementClass: i === 0 ? "official" : "independent",
        origin: s.origin,
        extractionMethod: s.extractionMethod,
        ownership: s.ownership,
        documentPurpose: s.documentPurpose,
        authorityTier: s.authorityTier,
        completeness: s.completeness,
        accessDate: s.accessDate,
        excerpts: [s.text],
      })),
      conflicts: [],
      missingInformation: [],
      limitations: [],
      methodology: [],
      usage: { limits: { pages: 25, searches: 10, ai: 7 }, used: { pages: 25, searches: 10, ai: 5 }, pagesRetrieved: 25, estInputTokens: 12000, reportedTokens: 0, aiAttempts: [] },
      warnings: [],
      plan,
      evidenceMatrix: savedMatrix,
      retryContext: {
        request: RequestSchema.parse({ url: "https://deep-target.example/", mode: "custom", depth: "deep", question: "Revenue and adoption" }),
        domains: ["deep-target.example"],
        passages: savedPassages,
        failures: [],
      },
    };
    const urlsCalled: string[] = [];
    const out = await withMockEnv({ GEMINI_API_KEY: "", GROQ_API_KEY: "gsk_mock", OPENROUTER_API_KEY: "sk-or-v1-mock" }, () =>
      retryReportAnalysis({ report: saved40 }, () => {}, undefined, {
        fetchImpl: async (url) => {
          urlsCalled.push(String(url));
          assert.ok(String(url).includes("api.groq.com"), `Expected Groq synthesis call only, got ${url}`);
          const sections = plan.sections.map((heading) => ({
            heading,
            blocks: [{ type: "paragraph", text: `${heading}: Across the forty collected public sources, independent reporting and official disclosures consistently confirm that Deep Target reached 4.2 million active teams and $420 million in annual recurring revenue in 2025 across enterprise deployments. Enterprise adoption accelerated alongside expanded multi-region hosting, automated compliance controls, and seat-based team expansion across North American and European engineering organizations, establishing sustained commercial momentum throughout the 2025 reporting period.`, claimRefs: ["c1"] }],
          }));
          return new Response(
            JSON.stringify({
              choices: [{ message: { content: JSON.stringify({
                title: "Deep Target Revenue & Adoption",
                executiveSummary: { text: "Deep Target reached 4.2 million active teams and $420 million annual revenue in 2025.", claimRefs: ["c1"] },
                keyFindings: [{ text: "4.2 million active teams and $420 million annual revenue reported in 2025.", claimRefs: ["c1"] }],
                sections,
                claims: [{ ref: "c1", text: "Deep Target reached 4.2 million active teams and $420 million annual revenue in 2025 across enterprise deployments.", evidenceIds: ["e1", "e2"], kind: "fact", conflict: false }],
                missingInformation: [],
                conflicts: [],
              }) }, finish_reason: "stop" }],
              usage: { prompt_tokens: 2100, completion_tokens: 750, total_tokens: 2850 },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        },
      }),
    );
    assert.equal(out.status, "completed");
    assert.equal(out.report?.sources.length, 40, "All 40 saved sources must be preserved");
    assert.ok(urlsCalled.every((u) => u.includes("api.groq.com")), "0 website fetches, 0 searches, 0 OpenRouter calls");
    return `40 saved sources retried cleanly via Groq (${urlsCalled.length} AI call, 0 fetches, 0 searches)`;
  });

  await test("V3.2.6 Test J: Availability check passes, then synthesis fails -> evidence preserved as partial without false completion", async () => {
    let callNo = 0;
    const out = await withMockEnv({ GEMINI_API_KEY: "", GROQ_API_KEY: "gsk_mock", OPENROUTER_API_KEY: "" }, () =>
      runResearch(
        { url: "https://ambercloud.example/", mode: "website_summary", depth: "standard", reportLength: "concise", external: false, pdf: false },
        () => {},
        undefined,
        {
          availabilityProbe: "always",
          fetchPage: async (u) => mkPage(u, "AmberCloud", "AmberCloud provides distributed SQL databases with automated multi-region failover, global read replicas, point-in-time recovery, and serverless scaling for production web applications."),
          discover: async () => ({ candidates: [], robotsChecked: true, sitemapsChecked: 0, warnings: [] }),
          fetchImpl: async () => {
            callNo++;
            if (callNo === 1) {
              // Probe passes!
              return new Response(
                JSON.stringify({ choices: [{ message: { content: "OK" }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } }),
                { status: 200, headers: { "content-type": "application/json" } },
              );
            }
            // Full synthesis fails with 503
            return new Response(JSON.stringify({ error: { message: "upstream overload" } }), { status: 503 });
          },
        },
      ),
    );
    assert.equal(out.status, "partial");
    assert.equal(out.report?.status, "partial");
    assert.equal(out.report?.analysisStatus, "evidence_only");
    assert.ok((out.report?.sources.length ?? 0) >= 1, "Evidence must be preserved");
    assert.equal(out.report?.usage.accounting?.availabilityChecks, 1, "Probe must be accounted in availabilityChecks");
    assert.equal(out.report?.usage.accounting?.aiRequestAttempts, 2, "Both probe (1) + failed synthesis (1) must be counted");
    return `probe passed (1) -> synthesis failed (503) -> evidence preserved cleanly as evidence_only partial (2 total AI attempts accounted)`;
  });

  await test("V3.2.6 Test K: Concurrent availability checks -> single-flight deduplication executes exactly 1 probe", async () => {
    let probeHits = 0;
    const [r1, r2] = await withMockEnv({ GEMINI_API_KEY: "", GROQ_API_KEY: "gsk_mock", OPENROUTER_API_KEY: "" }, async () => {
      const b1 = new Budget("standard");
      const b2 = new Budget("standard");
      const slowFetch: typeof fetch = async () => {
        probeHits++;
        await new Promise((res) => setTimeout(res, 25));
        return new Response(
          JSON.stringify({ choices: [{ message: { content: "OK" }, finish_reason: "stop" }], usage: { prompt_tokens: 8, completion_tokens: 2, total_tokens: 10 } }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      };
      return Promise.all([
        ensureAiAvailability(b1, { allowProbe: true, fetchImpl: slowFetch, dedupKey: "shared-job" }),
        ensureAiAvailability(b2, { allowProbe: true, fetchImpl: slowFetch, dedupKey: "shared-job" }),
      ]);
    });
    assert.equal(probeHits, 1, `Concurrent identical checks must deduplicate to 1 probe, got ${probeHits}`);
    assert.equal(r1.available, true);
    assert.equal(r2.available, true);
    return `2 concurrent availability checks deduplicated to 1 network probe`;
  });

  await test("V3.2.6 Test L: Availability request accounting -> probes, failed attempts & synthesis requests all accurately counted", async () => {
    let calls = 0;
    const out = await withMockEnv({ GEMINI_API_KEY: "gem-k", GROQ_API_KEY: "gsk_mock", OPENROUTER_API_KEY: "" }, () =>
      runResearch(
        { url: "https://kestrel.example/", mode: "website_summary", depth: "standard", reportLength: "concise", external: false, pdf: false },
        () => {},
        undefined,
        {
          availabilityProbe: "always",
          fetchPage: async (u) => mkPage(u, "Kestrel AI", "Kestrel AI builds automated QA testing pipelines for mobile apps starting at $49/month with a free developer sandbox."),
          discover: async () => ({ candidates: [], robotsChecked: true, sitemapsChecked: 0, warnings: [] }),
          fetchImpl: async (url) => {
            calls++;
            const u = String(url);
            if (u.includes("generativelanguage.googleapis.com")) {
              return new Response(JSON.stringify({ error: { status: "UNAVAILABLE", message: "service unavailable" } }), { status: 503 });
            }
            if (calls === 2) {
              // Groq probe succeeds!
              return new Response(
                JSON.stringify({ choices: [{ message: { content: "OK" }, finish_reason: "stop" }], usage: { prompt_tokens: 8, completion_tokens: 2, total_tokens: 10 } }),
                { status: 200, headers: { "content-type": "application/json" } },
              );
            }
            // Groq synthesis succeeds!
            return new Response(
              JSON.stringify({
                choices: [{ message: { content: JSON.stringify({
                  title: "Kestrel AI Summary",
                  executiveSummary: { text: "Kestrel AI builds automated mobile QA pipelines starting at $49/month with a free sandbox.", claimRefs: ["c1"] },
                  keyFindings: [{ text: "Mobile QA pipelines starting at $49/month with free developer sandbox.", claimRefs: ["c1"] }],
                  sections: [
                    { heading: "Website and Entity Overview", blocks: [{ type: "paragraph", text: "Kestrel AI provides automated QA testing pipelines for mobile applications.", claimRefs: ["c1"] }] },
                    { heading: "Core Products and Services", blocks: [{ type: "paragraph", text: "Core product is automated mobile QA testing pipelines.", claimRefs: ["c1"] }] },
                    { heading: "Pricing and Access Model", blocks: [{ type: "paragraph", text: "Plans start at $49/month alongside a free developer sandbox.", claimRefs: ["c1"] }] },
                    { heading: "Target Audience and Value Proposition", blocks: [{ type: "paragraph", text: "Built for mobile engineering teams automating QA.", claimRefs: ["c1"] }] },
                  ],
                  claims: [{ ref: "c1", text: "Kestrel AI builds automated QA testing pipelines for mobile apps starting at $49/month with a free developer sandbox.", evidenceIds: ["e1"], kind: "fact", conflict: false }],
                  missingInformation: [],
                  conflicts: [],
                }) }, finish_reason: "stop" }],
                usage: { prompt_tokens: 340, completion_tokens: 220, total_tokens: 560 },
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          },
        },
      ),
    );
    assert.equal(out.status, "completed");
    assert.equal(calls, 3, "Expected 1 failed Gemini probe + 1 successful Groq probe + 1 Groq synthesis = 3 calls");
    assert.equal(out.report?.usage.accounting?.availabilityChecks, 2, "2 probe calls (1 failed Gemini + 1 ok Groq) counted");
    assert.equal(out.report?.usage.accounting?.aiRequestAttempts, 3, "All 3 AI calls counted in aiRequestAttempts");
    assert.equal(out.report?.usage.aiAttempts.length, 3, "All 3 attempts recorded in aiAttempts log");
    return `all 3 calls accounted (2 probes [1 failed Gemini + 1 ok Groq] + 1 Groq synthesis = 3/4 Standard AI budget)`;
  });

  // =========================================================================
  // RESEARCH CONTEXT ISOLATION & ENTITY CONSISTENCY SUITE (TESTS A–J)
  // =========================================================================
  function withMockLocalStorage<T>(fn: (store: Map<string, string>) => Promise<T> | T): Promise<T> {
    const store = new Map<string, string>();
    const prevWin = (globalThis as unknown as { window?: unknown }).window;
    (globalThis as unknown as { window: unknown }).window = {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => { store.set(k, String(v)); },
        removeItem: (k: string) => { store.delete(k); },
        clear: () => { store.clear(); },
      },
    };
    return Promise.resolve()
      .then(() => fn(store))
      .finally(() => {
        if (prevWin === undefined) delete (globalThis as unknown as { window?: unknown }).window;
        else (globalThis as unknown as { window?: unknown }).window = prevWin;
      });
  }

  await test("Context Isolation Test A: Research YouTube -> start new research for Grok (ZERO YouTube context)", async () => {
    await withMockLocalStorage(() => {
      const ytSession = createResearchSessionId();
      const ytTarget = buildTargetKey("youtube.com");
      const ytCtx = buildResearchContextKey({ url: "youtube.com", mode: "custom", depth: "standard", reportLength: "standard", question: "Users daily" });
      saveResearchDraft({
        sessionId: ytSession,
        url: "youtube.com",
        mode: "custom",
        question: "Users daily",
        targetSubject: "YouTube",
        editedObjective: "Custom Research of YouTube (youtube.com) (including: Users daily)",
        editedTopics: ["Primary Focus: Users daily"],
        editedSearchQueries: ['"YouTube" Users daily'],
      });
      saveSessionPlanDraft(ytSession, ytTarget, ytCtx, {
        answers: { focus: "Daily users" },
        targetSubject: "YouTube",
        editedObjective: "Custom Research of YouTube (youtube.com) (including: Users daily)",
        editedTopics: ["Primary Focus: Users daily"],
        editedSearchQueries: ['"YouTube" Users daily'],
      });

      // Now switch target to grok.com (new research session)
      const grokDraft = saveResearchDraft({ url: "grok.com", mode: "custom" })!;
      assert.notEqual(grokDraft.sessionId, ytSession, "Changing target must create a new sessionId");
      assert.equal(grokDraft.targetKey, "https://grok.com");
      assert.equal(grokDraft.targetSubject, undefined, "Stale YouTube targetSubject must be cleared");
      assert.equal(grokDraft.editedObjective, undefined, "Stale YouTube objective must be cleared");
      assert.equal(grokDraft.editedTopics, undefined, "Stale YouTube topics must be cleared");
      assert.equal(grokDraft.editedSearchQueries, undefined, "Stale YouTube queries must be cleared");
      assert.equal(grokDraft.question, "", "Previous session custom instruction ('Users daily') must NOT silently carry into Grok");
      assert.deepEqual(grokDraft.answers, {}, "Stale questionnaire answers must be cleared");

      const grokPlan = buildPlan({ url: "grok.com", mode: "custom", depth: "standard", sessionId: grokDraft.sessionId, contextKey: grokDraft.contextKey });
      assert.equal(grokPlan.targetSubject, "Grok");
      assert.ok(!/youtube/i.test(grokPlan.objective), `Grok plan objective must not mention YouTube: ${grokPlan.objective}`);
      assert.ok(grokPlan.searchQueries.every((q) => !/youtube/i.test(q)), "Grok queries must not contain YouTube");
      assert.equal(validatePlanEntityConsistency(["grok.com"], grokPlan).valid, true);
    });
    return `YouTube -> Grok produced fresh sessionId & clean Grok plan with zero YouTube leakage`;
  });

  await test("Context Isolation Test B: Research Grok -> change target to GitHub (ZERO Grok context)", async () => {
    await withMockLocalStorage(() => {
      const s1 = saveResearchDraft({
        url: "grok.com",
        mode: "brand",
        targetSubject: "Grok",
        editedObjective: "Brand Analysis of Grok (grok.com)",
        editedSearchQueries: ['"Grok" official brand guidelines'],
      })!;
      const s2 = saveResearchDraft({ url: "https://github.com/", mode: "brand" })!;
      assert.notEqual(s2.sessionId, s1.sessionId);
      assert.equal(s2.targetKey, "https://github.com");
      assert.equal(s2.targetSubject, undefined);
      assert.equal(s2.editedObjective, undefined);
      assert.equal(s2.editedSearchQueries, undefined);
      const ghPlan = buildPlan({ url: "https://github.com/", mode: "brand", sessionId: s2.sessionId, contextKey: s2.contextKey });
      assert.equal(ghPlan.targetSubject, "GitHub");
      assert.ok(!/grok/i.test(ghPlan.objective));
      assert.equal(validatePlanEntityConsistency(["https://github.com/"], ghPlan).valid, true);
    });
    return `Grok -> GitHub produced clean GitHub plan with zero Grok leakage`;
  });

  await test("Context Isolation Test C: Generate plan, go back, change URL -> previous plan invalidated", async () => {
    await withMockLocalStorage(() => {
      const d1 = saveResearchDraft({ url: "stripe.com", mode: "product_pricing", question: "Enterprise billing" })!;
      saveSessionPlanDraft(d1.sessionId, d1.targetKey, d1.contextKey, {
        answers: { segment: "Enterprise" },
        targetSubject: "Stripe",
        editedObjective: "Product & Pricing Analysis of Stripe (stripe.com)",
        editedSections: ["Stripe Billing Tiers"],
        editedSearchQueries: ['"Stripe" pricing'],
      });
      // User goes back to Stage 1 and changes URL to linear.app
      const d2 = saveResearchDraft({ url: "linear.app", mode: "product_pricing" })!;
      assert.notEqual(d2.sessionId, d1.sessionId);
      assert.equal(d2.editedObjective, undefined);
      assert.equal(d2.editedSections, undefined);
      assert.equal(d2.question, "");
      assert.equal(loadPlanForContext(d2.contextKey, d2.targetKey), null, "New target must not hit previous target's plan cache");
    });
    return `changing URL after generating plan cleanly invalidated previous session & plan cache`;
  });

  await test("Context Isolation Test D: Generate plan, go back WITHOUT changing URL -> draft preserved", async () => {
    await withMockLocalStorage(() => {
      const d1 = saveResearchDraft({ url: "https://grok.com/", mode: "brand", depth: "deep", question: "Analyze tone" })!;
      const savedOk = saveSessionPlanDraft(d1.sessionId, d1.targetKey, d1.contextKey, {
        answers: { audience: "Developers" },
        targetSubject: "Grok",
        editedObjective: "Brand Analysis of Grok (grok.com) — tone study",
        editedTopics: ["Brand Voice: Analyze tone"],
        editedSections: ["Brand Voice and Tone"],
        editedSearchQueries: ['"Grok" tone'],
      });
      assert.equal(savedOk, true);

      // User navigates back to Stage 1 with same normalized URL (`grok.com` == `https://grok.com/`)
      const restored = loadResearchDraft(buildTargetKey("grok.com"))!;
      assert.ok(restored);
      assert.equal(restored.sessionId, d1.sessionId, "Same target must preserve sessionId");
      assert.equal(restored.question, "Analyze tone");
      assert.equal(restored.editedObjective, "Brand Analysis of Grok (grok.com) — tone study");
      assert.deepEqual(restored.answers, { audience: "Developers" });
      const cached = loadPlanForContext(restored.contextKey, restored.targetKey);
      assert.equal(cached?.editedObjective, "Brand Analysis of Grok (grok.com) — tone study");
    });
    return `returning to Stage 1 without changing URL preserved exact sessionId, question, answers & edited plan`;
  });

  await test("Context Isolation Test E: Browser refresh restores ONLY the matching session & purges legacy awra.draft.v1", async () => {
    await withMockLocalStorage((rawStore) => {
      // Seed corrupted legacy v1 key (representing old browser state before fix)
      rawStore.set("awra.draft.v1", JSON.stringify({ url: "grok.com", targetSubject: "YouTube", editedObjective: "YouTube (youtube.com)" }));
      assert.equal(loadResearchDraft(), null, "Legacy unkeyed awra.draft.v1 must be purged and never hydrated");
      assert.equal(rawStore.has("awra.draft.v1"), false);

      // Create two distinct sessions in v2 cache
      const dYt = saveResearchDraft({ url: "youtube.com", mode: "custom", question: "Users daily" })!;
      saveSessionPlanDraft(dYt.sessionId, dYt.targetKey, dYt.contextKey, {
        answers: {},
        targetSubject: "YouTube",
        editedObjective: "Custom Research of YouTube (youtube.com)",
      });
      const dGrok = saveResearchDraft({ url: "grok.com", mode: "custom", question: "Model benchmarks" })!;
      saveSessionPlanDraft(dGrok.sessionId, dGrok.targetKey, dGrok.contextKey, {
        answers: {},
        targetSubject: "Grok",
        editedObjective: "Custom Research of Grok (grok.com)",
      });

      // Refresh on grok.com -> restores ONLY Grok
      const afterRefresh = loadResearchDraft(buildTargetKey("grok.com"))!;
      assert.equal(afterRefresh.sessionId, dGrok.sessionId);
      assert.equal(afterRefresh.editedObjective, "Custom Research of Grok (grok.com)");
      // Requesting draft for youtube.com does NOT return Grok's active draft
      assert.equal(loadResearchDraft(buildTargetKey("youtube.com")), null);
      // But context-keyed cache still isolates both cleanly without cross-bleed
      assert.equal(loadPlanForContext(dGrok.contextKey, dGrok.targetKey)?.targetSubject, "Grok");
      assert.equal(loadPlanForContext(dYt.contextKey, dYt.targetKey)?.targetSubject, "YouTube");
      clearAllPlanCaches();
    });
    return `legacy awra.draft.v1 purged; browser refresh restored strictly the matching session`;
  });

  await test("Context Isolation Test F: Obsolete request / delayed save returning after newer session is IGNORED", async () => {
    await withMockLocalStorage(() => {
      const yt = saveResearchDraft({ url: "youtube.com", mode: "custom", question: "Users daily" })!;
      const grok = saveResearchDraft({ url: "grok.com", mode: "custom", question: "xAI roadmap" })!;

      // Simulate a delayed 260ms debounced PlanEditor flush from the obsolete YouTube session firing AFTER Grok became active!
      const wroteStale = saveSessionPlanDraft(yt.sessionId, yt.targetKey, yt.contextKey, {
        answers: { stale: "yes" },
        targetSubject: "YouTube",
        editedObjective: "Custom Research of YouTube (youtube.com): Users daily",
      });
      assert.equal(wroteStale, false, "Obsolete YouTube debounced flush MUST be rejected when Grok is active");

      const active = loadResearchDraft()!;
      assert.equal(active.sessionId, grok.sessionId);
      assert.equal(active.targetKey, "https://grok.com");
      assert.equal(active.targetSubject, undefined);
      assert.equal(active.question, "xAI roadmap");
    });
    return `obsolete YouTube delayed write rejected; active Grok session remained completely untouched`;
  });

  await test("Context Isolation Test G: Different profiles/paths on the same domain have independent entity contexts", () => {
    const kRoot = normalizeTargetUrl("https://github.com/");
    const kAlice = normalizeTargetUrl("https://github.com/alice/");
    const kAliceRepo = normalizeTargetUrl("https://github.com/alice/awesome-tool/");
    const kBob = normalizeTargetUrl("https://github.com/bob");

    assert.equal(new Set([kRoot, kAlice, kAliceRepo, kBob]).size, 4, "All 4 paths on github.com must normalize to distinct keys");

    const planAlice = buildPlan({ url: "https://github.com/alice", mode: "personal_profile", depth: "quick" });
    const planBob = buildPlan({ url: "https://github.com/bob", mode: "personal_profile", depth: "quick" });
    const planRepo = buildPlan({ url: "https://github.com/alice/awesome-tool", mode: "product_pricing", depth: "quick" });

    assert.equal(planAlice.targetEntities?.[0]?.scopedPathPrefix, "/alice");
    assert.equal(planBob.targetEntities?.[0]?.scopedPathPrefix, "/bob");
    assert.equal(planRepo.targetEntities?.[0]?.scopedPathPrefix, "/alice/awesome-tool");

    // Cross-checking Alice's plan against Bob's URL or Root GitHub MUST fail entity consistency validation!
    assert.equal(validatePlanEntityConsistency(["https://github.com/alice"], planAlice).valid, true);
    assert.equal(validatePlanEntityConsistency(["https://github.com/bob"], planAlice).valid, false, "Alice plan must NOT validate for Bob URL");
    assert.equal(validatePlanEntityConsistency(["https://github.com/"], planAlice).valid, false, "Alice profile plan must NOT validate for github.com root");
    assert.equal(validatePlanEntityConsistency(["https://github.com/alice/awesome-tool"], planAlice).valid, false, "Profile plan must NOT validate for repo URL");
    return `4 paths on github.com produced 4 isolated entity contexts & cross-path validation caught all mismatches`;
  });

  await test("Context Isolation Test H: Opening an existing saved report restores strictly that report's own context", () => {
    const planYt = buildPlan({ url: "https://youtube.com/", mode: "custom", depth: "quick", question: "Users daily", sessionId: "sess_yt_1" });
    const planGrok = buildPlan({ url: "https://grok.com/", mode: "brand", depth: "quick", sessionId: "sess_grok_1" });
    assert.equal(planYt.sessionId, "sess_yt_1");
    assert.equal(planGrok.sessionId, "sess_grok_1");
    assert.equal(validatePlanEntityConsistency(["https://youtube.com/"], planYt).valid, true);
    assert.equal(validatePlanEntityConsistency(["https://grok.com/"], planGrok).valid, true);
    assert.equal(validatePlanEntityConsistency(["https://grok.com/"], planYt).valid, false);
    assert.equal(validatePlanEntityConsistency(["https://youtube.com/"], planGrok).valid, false);
    return `distinct saved report plans retain isolated sessionIds & fail cross-entity verification`;
  });

  await test("Context Isolation Test I: Forced mismatch between target URL (grok.com) and stale plan (YouTube) blocks BEFORE external API calls", async () => {
    let pageCalls = 0;
    let searchCalls = 0;
    let aiCalls = 0;
    const out = await withMockEnv({ GEMINI_API_KEY: "gem-k", GROQ_API_KEY: "gsk_mock" }, () =>
      runResearch(
        {
          url: "https://grok.com/",
          mode: "custom",
          depth: "standard",
          question: "Users daily",
          targetSubject: "YouTube",
          plan: {
            targetSubject: "YouTube",
            objective: "Custom Research of YouTube (youtube.com) (including: Users daily)",
            searchQueries: ['"YouTube" Users daily', '"YouTube" daily active users statistics'],
          },
        },
        () => {},
        undefined,
        {
          availabilityProbe: "always",
          fetchPage: async () => { pageCalls++; throw new Error("must not fetch mismatched target"); },
          search: async () => { searchCalls++; throw new Error("must not search mismatched target"); },
          fetchImpl: async () => { aiCalls++; throw new Error("must not probe/call AI on mismatched plan"); },
        },
      ),
    );
    assert.equal(out.status, "failed");
    assert.equal(out.error?.code, "PLAN_ENTITY_MISMATCH");
    assert.equal(out.error?.preCollection, true);
    assert.equal(pageCalls, 0, "0 website fetches allowed on mismatched plan");
    assert.equal(searchCalls, 0, "0 external searches allowed on mismatched plan");
    assert.equal(aiCalls, 0, "0 AI probes/calls allowed on mismatched plan");
    return `grok.com + YouTube plan blocked immediately with PLAN_ENTITY_MISMATCH (0 probes, 0 fetches, 0 searches)`;
  });

  await test("Context Isolation Test J: Retry AI Analysis on existing partial report reuses ONLY that report's original evidence", async () => {
    const planGrok = buildPlan({ url: "https://grok.com/", mode: "website_summary", depth: "quick", reportLength: "concise", sessionId: "sess_grok_partial" });
    const entities = planGrok.targetEntities ?? [];
    const srcGrok = mkResearchSource(
      "src_grok_1",
      "https://grok.com/",
      "Grok — xAI Conversational Assistant",
      "Grok is an AI assistant developed by xAI offering real-time web reasoning, coding assistance, and multimodal analysis across web and mobile apps with free and SuperGrok tiers.",
      entities,
      { origin: "user_provided" },
    );
    const partialGrok: Report = {
      id: "rpt_grok_iso",
      sessionId: "sess_grok_partial",
      title: "Grok Website Summary",
      mode: "website_summary",
      modeLabel: "Website Summary",
      depth: "quick",
      reportLength: "concise",
      citationStyle: "key",
      status: "partial",
      analysisStatus: "evidence_only",
      partialReason: "AI analysis unavailable",
      websites: ["https://grok.com/"],
      researchDate: "2026-12-07T00:00:00Z",
      executiveSummary: { text: "", claimIds: [], cites: [] },
      keyFindings: [],
      sections: [],
      claims: [],
      citations: [],
      sources: [
        {
          id: srcGrok.id,
          n: 1,
          cited: false,
          title: srcGrok.title,
          url: srcGrok.url,
          canonicalUrl: srcGrok.canonicalUrl,
          domain: srcGrok.domain,
          type: "official_website",
          statementClass: "official",
          origin: "user_provided",
          extractionMethod: "fetch_cheerio",
          ownership: srcGrok.ownership,
          documentPurpose: srcGrok.documentPurpose,
          authorityTier: srcGrok.authorityTier,
          completeness: "full_page",
          accessDate: srcGrok.accessDate,
          excerpts: [srcGrok.text],
        },
      ],
      conflicts: [],
      missingInformation: [],
      limitations: [],
      methodology: [],
      usage: { limits: { pages: 5, searches: 2, ai: 2 }, used: { pages: 1, searches: 0, ai: 1 }, pagesRetrieved: 1, estInputTokens: 400, reportedTokens: 0, aiAttempts: [] },
      warnings: [],
      plan: planGrok,
      retryContext: {
        request: RequestSchema.parse({ url: "https://grok.com/", mode: "website_summary", depth: "quick", reportLength: "concise", sessionId: "sess_grok_partial" }),
        domains: ["grok.com"],
        passages: [{ id: "e1", sourceId: "src_grok_1", text: srcGrok.text, kind: "text", score: 5 }],
        failures: [],
      },
    };

    let sawYouTubeInPrompt = false;
    let sawGrokInPrompt = false;
    const out = await withMockLocalStorage(async () => {
      // Even with a different active draft (YouTube) sitting in localStorage, Retry MUST use ONLY Grok's saved evidence!
      saveResearchDraft({ url: "youtube.com", mode: "custom", question: "Users daily", targetSubject: "YouTube" });
      return withMockEnv({ GEMINI_API_KEY: "", GROQ_API_KEY: "gsk_mock", OPENROUTER_API_KEY: "" }, () =>
        retryReportAnalysis({ report: partialGrok }, () => {}, undefined, {
          fetchImpl: async (_url, init) => {
            const prompt = String(JSON.parse(String(init?.body ?? "{}")).messages?.[1]?.content ?? "");
            if (/youtube/i.test(prompt)) sawYouTubeInPrompt = true;
            if (/grok\.com/i.test(prompt)) sawGrokInPrompt = true;
            return new Response(
              JSON.stringify({
                choices: [{ message: { content: JSON.stringify({
                  title: "Grok Website Summary",
                  executiveSummary: { text: "Grok is an AI assistant developed by xAI offering real-time web reasoning and coding assistance across free and SuperGrok tiers.", claimRefs: ["c1"] },
                  keyFindings: [{ text: "Developed by xAI with real-time web reasoning, coding assistance, and free plus SuperGrok tiers.", claimRefs: ["c1"] }],
                  sections: [
                    { heading: "Website and Entity Overview", blocks: [{ type: "paragraph", text: "Grok is a conversational AI assistant built by xAI for web and mobile.", claimRefs: ["c1"] }] },
                    { heading: "Core Products and Services", blocks: [{ type: "paragraph", text: "Capabilities include real-time web reasoning, coding assistance, and multimodal analysis.", claimRefs: ["c1"] }] },
                    { heading: "Pricing and Access Model", blocks: [{ type: "paragraph", text: "Access spans a free tier and SuperGrok paid subscriptions.", claimRefs: ["c1"] }] },
                    { heading: "Target Audience and Value Proposition", blocks: [{ type: "paragraph", text: "Serves users seeking real-time reasoning and coding help.", claimRefs: ["c1"] }] },
                  ],
                  claims: [{ ref: "c1", text: "Grok is an AI assistant developed by xAI offering real-time web reasoning, coding assistance, multimodal analysis, and free plus SuperGrok tiers.", evidenceIds: ["e1"], kind: "fact", conflict: false }],
                  missingInformation: [],
                  conflicts: [],
                }) }, finish_reason: "stop" }],
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          },
        }),
      );
    });
    assert.equal(out.status, "completed");
    assert.equal(out.report?.id, "rpt_grok_iso");
    assert.equal(sawGrokInPrompt, true);
    assert.equal(sawYouTubeInPrompt, false, "Retry must NEVER leak another session's YouTube draft into Grok's analysis");
    return `Grok retry reused strictly Grok's original evidence (0 YouTube leakage, 0 new fetches/searches)`;
  });

  // =========================================================================
  // AWRA V3.2.8 — Accurate Provider Tracking Regression Suite (0 Live Calls)
  // =========================================================================
  const mkTelemetryDraft = (heading1 = "Website and Entity Overview", heading2 = "Core Products and Services") => ({
    title: "Acme Cloud Research Report",
    executiveSummary: {
      text: "Acme Cloud provides managed developer hosting and enterprise database clusters founded in 2021 with transparent Pro and Enterprise pricing tiers.",
      claimRefs: ["c1"],
    },
    keyFindings: [
      { text: "Acme Cloud launched in 2021 offering managed developer hosting and automated database backups.", claimRefs: ["c1"] },
    ],
    sections: [
      { heading: heading1, blocks: [{ type: "paragraph", text: "Acme Cloud is a managed cloud hosting platform launched in 2021 for engineering teams.", claimRefs: ["c1"] }] },
      { heading: heading2, blocks: [{ type: "paragraph", text: "Core offerings include managed containers, automated PostgreSQL backups, and 24/7 enterprise support.", claimRefs: ["c1"] }] },
      { heading: "Pricing and Access Model", blocks: [{ type: "paragraph", text: "Pricing starts at $20 per month for Pro workspaces with custom Enterprise contracts.", claimRefs: ["c1"] }] },
      { heading: "Target Audience and Value Proposition", blocks: [{ type: "paragraph", text: "Built for startups and mid-market engineering teams seeking predictable deployment workflows.", claimRefs: ["c1"] }] },
    ],
    claims: [
      {
        ref: "c1",
        text: "Acme Cloud is a managed cloud hosting platform launched in 2021 offering containers, automated PostgreSQL backups, and Pro workspaces starting at $20 per month.",
        evidenceIds: ["e1"],
        kind: "fact",
        conflict: false,
      },
    ],
    missingInformation: [],
    conflicts: [],
  });

  const acmePage = () =>
    mkPage(
      "https://acmecloud.example/",
      "Acme Cloud — Managed Developer Hosting",
      "Acme Cloud is a managed cloud hosting platform launched in 2021 offering managed containers, automated PostgreSQL backups, and Pro workspaces starting at $20 per month with custom Enterprise contracts for engineering teams.",
    );

  await test("V3.2.8-1: Gemini generation records actual respondingModel, actual tokens, and separate research provider telemetry", async () => {
    const out = await withMockEnv(
      { GEMINI_API_KEY: "gem-v328", GROQ_API_KEY: "gsk-v328", OPENROUTER_API_KEY: "or-v328" },
      () =>
        runResearch(
          { url: "https://acmecloud.example/", mode: "website_summary", depth: "quick", reportLength: "concise", external: true },
          () => {},
          undefined,
          {
            availabilityProbe: "skip",
            fetchPage: async () => acmePage(),
            discover: async () => ({ candidates: [], robotsChecked: false, sitemapsChecked: 0, warnings: [] }),
            search: async () => ({
              results: [
                mkSearch(
                  "https://news.example/acme-cloud-review",
                  "Independent Review of Acme Cloud",
                  "Acme Cloud launched in 2021 with $20/month Pro hosting and managed PostgreSQL clusters.",
                ),
              ],
            }),
            fetchImpl: async () =>
              new Response(
                JSON.stringify({
                  modelVersion: "gemini-3.8-flash-001",
                  candidates: [{ content: { parts: [{ text: JSON.stringify(mkTelemetryDraft()) }] }, finishReason: "STOP" }],
                  usageMetadata: { promptTokenCount: 612, candidatesTokenCount: 418, totalTokenCount: 1030 },
                }),
                { status: 200, headers: { "content-type": "application/json" } },
              ),
          },
        ),
    );
    const t = out.report?.generationTelemetry;
    assert.ok(t, "generationTelemetry must be persisted on generated report");
    assert.equal(t.primaryProvider, "gemini");
    assert.equal(t.primaryRequestedModel, "gemini-3.8-flash");
    assert.equal(t.primaryRespondingModel, "gemini-3.8-flash-001");
    assert.equal(t.actualInputTokens, 612);
    assert.equal(t.actualOutputTokens, 418);
    assert.equal(t.actualTotalTokens, 1030);
    assert.ok(t.estimatedInputTokens > 0, "estimatedInputTokens must be tracked separately");
    assert.equal(t.requestsByPurpose.report_synthesis, 1);
    assert.deepEqual(t.researchProviders.searchProvidersUsed, ["Tavily"]);
    assert.ok(t.researchProviders.extractionProvidersUsed.includes("Native Fetch"));
    assert.ok(t.researchProviders.extractionProvidersUsed.includes("Cheerio"));
    assert.equal(t.researchProviders.tavilySearches >= 1, true);
    assert.equal(t.researchProviders.nativeFetchReads >= 1, true);
    return `Gemini (${t.primaryRespondingModel}), 1030 actual tok, Tavily + Native Fetch/Cheerio tracked separately`;
  });

  await test("V3.2.8-2: Groq fallback after Gemini failure records both failed and successful attempts (never inferred as Gemini)", async () => {
    const out = await withMockEnv(
      { GEMINI_API_KEY: "gem-v328", GROQ_API_KEY: "gsk-v328", OPENROUTER_API_KEY: "or-v328" },
      () =>
        runResearch(
          { url: "https://acmecloud.example/", mode: "website_summary", depth: "quick", reportLength: "concise", external: false },
          () => {},
          undefined,
          {
            availabilityProbe: "skip",
            fetchPage: async () => acmePage(),
            discover: async () => ({ candidates: [], robotsChecked: false, sitemapsChecked: 0, warnings: [] }),
            fetchImpl: async (url) => {
              const u = String(url);
              if (u.includes("generativelanguage.googleapis.com")) {
                return new Response(JSON.stringify({ error: { message: "Rate limit exceeded", status: "RESOURCE_EXHAUSTED" } }), {
                  status: 429,
                  headers: { "content-type": "application/json" },
                });
              }
              return new Response(
                JSON.stringify({
                  model: "openai/gpt-oss-120b",
                  choices: [{ message: { content: JSON.stringify(mkTelemetryDraft()) }, finish_reason: "stop" }],
                  usage: { prompt_tokens: 720, completion_tokens: 390, total_tokens: 1110 },
                }),
                { status: 200, headers: { "content-type": "application/json" } },
              );
            },
          },
        ),
    );
    const t = out.report?.generationTelemetry;
    assert.ok(t);
    assert.equal(t.primaryProvider, "groq", "Must record actual responding provider Groq, never infer Gemini from priority");
    assert.equal(t.primaryRequestedModel, "openai/gpt-oss-120b");
    assert.equal(t.failedAiRequests, 1);
    assert.equal(t.successfulAiRequests, 1);
    assert.equal(t.attempts.length, 2);
    assert.equal(t.attempts[0].provider, "gemini");
    assert.equal(t.attempts[0].ok, false);
    assert.equal(t.attempts[0].status, 429);
    assert.equal(t.attempts[1].provider, "groq");
    assert.equal(t.attempts[1].ok, true);
    assert.equal(t.executionOrder[0], "gemini/gemini-3.8-flash");
    assert.equal(t.executionOrder[1], "groq/openai/gpt-oss-120b");
    assert.equal(t.contributingModels.length, 1);
    assert.equal(t.contributingModels[0].provider, "groq");
    return `Gemini 429 failed -> Groq succeeded; executionOrder=${t.executionOrder.join(" -> ")}`;
  });

  await test("V3.2.8-3: OpenRouter last-resort captures distinct underlying respondingModel", async () => {
    const out = await withMockEnv(
      { GEMINI_API_KEY: "", GROQ_API_KEY: "", OPENROUTER_API_KEY: "or-v328" },
      () =>
        runResearch(
          { url: "https://acmecloud.example/", mode: "website_summary", depth: "quick", reportLength: "concise", external: false },
          () => {},
          undefined,
          {
            availabilityProbe: "skip",
            fetchPage: async () => acmePage(),
            discover: async () => ({ candidates: [], robotsChecked: false, sitemapsChecked: 0, warnings: [] }),
            fetchImpl: async () =>
              new Response(
                JSON.stringify({
                  model: "meta-llama/llama-3.3-70b-instruct:free",
                  choices: [{ message: { content: JSON.stringify(mkTelemetryDraft()) }, finish_reason: "stop" }],
                  usage: { prompt_tokens: 680, completion_tokens: 340, total_tokens: 1020 },
                }),
                { status: 200, headers: { "content-type": "application/json" } },
              ),
          },
        ),
    );
    const t = out.report?.generationTelemetry;
    assert.ok(t);
    assert.equal(t.primaryProvider, "openrouter");
    assert.equal(t.primaryRequestedModel, "openrouter/free");
    assert.equal(t.primaryRespondingModel, "meta-llama/llama-3.3-70b-instruct:free");
    assert.equal(t.contributingModels[0].requestedModel, "openrouter/free");
    assert.equal(t.contributingModels[0].respondingModel, "meta-llama/llama-3.3-70b-instruct:free");
    return `OpenRouter requested=${t.primaryRequestedModel}, responded=${t.primaryRespondingModel}`;
  });

  await test("V3.2.8-4: Multiple models contributing to one report are all recorded with their purposes", async () => {
    let callCount = 0;
    const out = await withMockEnv(
      { GEMINI_API_KEY: "gem-v328", GROQ_API_KEY: "gsk-v328", OPENROUTER_API_KEY: "" },
      () =>
        runResearch(
          { url: "https://acmecloud.example/", mode: "website_summary", depth: "standard", reportLength: "standard", external: false },
          () => {},
          undefined,
          {
            availabilityProbe: "skip",
            fetchPage: async (u) =>
              mkPage(
                u,
                "Acme Cloud — Platform & Pricing",
                "Acme Cloud is a managed cloud hosting platform launched in 2021 offering managed containers, automated PostgreSQL backups, and Pro workspaces starting at $20 per month. Enterprise plans include SOC 2 Type II compliance, SSO, and 99.99% uptime SLAs. Customers span SaaS startups and fintech engineering teams across North America and Europe.",
              ),
            discover: async () => ({
              candidates: [{ url: "https://acmecloud.example/pricing", score: 10, categories: ["pricing"], source: "homepage" }],
              robotsChecked: false,
              sitemapsChecked: 0,
              warnings: [],
            }),
            fetchImpl: async (url) => {
              callCount++;
              const u = String(url);
              if (callCount === 1 && u.includes("generativelanguage.googleapis.com")) {
                // First synthesis call returns truncated output with only 1 section -> triggers section_continuation!
                const partial = mkTelemetryDraft();
                partial.sections = [partial.sections[0]];
                return new Response(
                  JSON.stringify({
                    modelVersion: "gemini-3.8-flash",
                    candidates: [{ content: { parts: [{ text: JSON.stringify(partial) }] }, finishReason: "MAX_TOKENS" }],
                    usageMetadata: { promptTokenCount: 800, candidatesTokenCount: 250, totalTokenCount: 1050 },
                  }),
                  { status: 200, headers: { "content-type": "application/json" } },
                );
              }
              if (u.includes("generativelanguage.googleapis.com")) {
                // Second batch fails on Gemini -> falls back to Groq for section_continuation
                return new Response(JSON.stringify({ error: { message: "Overloaded" } }), { status: 429 });
              }
              const cont = mkTelemetryDraft();
              cont.sections = cont.sections.slice(1);
              cont.claims = cont.claims.map((c) => ({ ...c, ref: "b_c1" }));
              cont.sections.forEach((s) =>
                s.blocks.forEach((b) => {
                  if ("claimRefs" in b) b.claimRefs = ["b_c1"];
                }),
              );
              return new Response(
                JSON.stringify({
                  model: "openai/gpt-oss-120b",
                  choices: [{ message: { content: JSON.stringify(cont) }, finish_reason: "stop" }],
                  usage: { prompt_tokens: 510, completion_tokens: 310, total_tokens: 820 },
                }),
                { status: 200, headers: { "content-type": "application/json" } },
              );
            },
          },
        ),
    );
    const t = out.report?.generationTelemetry;
    assert.ok(t);
    assert.equal(t.contributingModels.length, 2, "Both Gemini and Groq must be recorded in contributingModels");
    assert.equal(t.contributingModels[0].provider, "gemini");
    assert.ok(t.contributingModels[0].purposes.includes("report_synthesis"));
    assert.equal(t.contributingModels[1].provider, "groq");
    assert.ok(t.contributingModels[1].purposes.includes("section_continuation"));
    assert.equal(t.requestsByPurpose.report_synthesis, 1);
    assert.ok((t.requestsByPurpose.section_continuation ?? 0) >= 2);
    assert.equal(t.actualTotalTokens, 1050 + 820);
    return `Multi-model report tracked: ${t.contributingModels.map((m) => `${m.provider}/${m.requestedModel} [${m.purposes.join(",")}]`).join(" + ")}`;
  });

  await test("V3.2.8-5: Availability check attempts are distinguished from synthesis attempts and never set as report generator", async () => {
    let geminiCalls = 0;
    const out = await withMockEnv(
      { GEMINI_API_KEY: "gem-v328", GROQ_API_KEY: "gsk-v328", OPENROUTER_API_KEY: "" },
      () =>
        runResearch(
          { url: "https://acmecloud.example/", mode: "website_summary", depth: "standard", reportLength: "concise", external: false },
          () => {},
          undefined,
          {
            availabilityProbe: "always",
            fetchPage: async () => acmePage(),
            discover: async () => ({ candidates: [], robotsChecked: false, sitemapsChecked: 0, warnings: [] }),
            fetchImpl: async (url) => {
              const u = String(url);
              if (u.includes("generativelanguage.googleapis.com")) {
                geminiCalls++;
                if (geminiCalls === 1) {
                  // Minimal availability probe succeeds
                  return new Response(
                    JSON.stringify({
                      modelVersion: "gemini-3.8-flash",
                      candidates: [{ content: { parts: [{ text: "ok" }] }, finishReason: "STOP" }],
                      usageMetadata: { promptTokenCount: 4, candidatesTokenCount: 2, totalTokenCount: 6 },
                    }),
                    { status: 200, headers: { "content-type": "application/json" } },
                  );
                }
                // Synthesis fails on Gemini -> Groq handles actual synthesis
                return new Response(JSON.stringify({ error: { message: "Quota hit" } }), { status: 429 });
              }
              return new Response(
                JSON.stringify({
                  model: "openai/gpt-oss-120b",
                  choices: [{ message: { content: JSON.stringify(mkTelemetryDraft()) }, finish_reason: "stop" }],
                  usage: { prompt_tokens: 550, completion_tokens: 280, total_tokens: 830 },
                }),
                { status: 200, headers: { "content-type": "application/json" } },
              );
            },
          },
        ),
    );
    const t = out.report?.generationTelemetry;
    assert.ok(t);
    assert.equal(t.requestsByPurpose.availability_check, 1);
    assert.equal(t.requestsByPurpose.report_synthesis, 2);
    assert.equal(t.primaryProvider, "groq", "Probe success on Gemini must NOT override actual synthesis model Groq");
    assert.equal(t.contributingModels.length, 1);
    assert.equal(t.contributingModels[0].provider, "groq");
    return `availability_check=1 (gemini), report_synthesis=2 (gemini fail -> groq ok), generator=groq`;
  });

  await test("V3.2.8-6: Serverless runtime (VERCEL=1) reports 'Unknown server-instance status' after health reset", async () => {
    await withMockEnv(
      { VERCEL: "1", GEMINI_API_KEY: "gem-v328", GROQ_API_KEY: "gsk-v328", OPENROUTER_API_KEY: "or-v328" },
      async () => {
        providerHealth.clear();
        const statuses = providerStatuses();
        const gem = statuses.find((p) => p.id === "gemini")!;
        const groq = statuses.find((p) => p.id === "groq")!;
        assert.equal(gem.availability, "unknown_instance");
        assert.equal(gem.statusLabel, "Unknown server-instance status");
        assert.equal(groq.availability, "unknown_instance");
        assert.equal(groq.statusLabel, "Unknown server-instance status");
        // Routing priority remains Gemini -> Groq -> OpenRouter
        assert.equal(preferredAiProvider()?.id, "gemini");
      },
    );
    return `VERCEL=1 fresh container shows 'Unknown server-instance status' while preserving strict priority`;
  });

  await test("V3.2.8-7: Telemetry persists across JSON export/import, appears in Markdown/HTML exports, and keeps legacy reports compatible", async () => {
    const out = await withMockEnv(
      { GEMINI_API_KEY: "gem-v328", GROQ_API_KEY: "", OPENROUTER_API_KEY: "" },
      () =>
        runResearch(
          { url: "https://acmecloud.example/", mode: "website_summary", depth: "quick", reportLength: "concise", external: false },
          () => {},
          undefined,
          {
            availabilityProbe: "skip",
            fetchPage: async () => acmePage(),
            discover: async () => ({ candidates: [], robotsChecked: false, sitemapsChecked: 0, warnings: [] }),
            fetchImpl: async () => geminiJsonRes(mkTelemetryDraft()),
          },
        ),
    );
    assert.ok(out.report?.generationTelemetry);
    const doc = { report: out.report!, hidden: [], excluded: [] };
    const style = defaultStyle(out.report!.citationStyle);

    // JSON round-trip persistence
    const jsonText = exportJson(doc, style);
    assert.ok(!jsonText.includes("gem-v328"), "Export must never leak API keys");
    const imported = parseImportedJson(jsonText);
    assert.deepEqual(imported.doc.report.generationTelemetry, out.report!.generationTelemetry);

    // Markdown & HTML include generation details when includeAiDiagnostics is enabled (separate from methodology)
    const md = exportMarkdown(doc, style, { includeMethodology: true, includeAiDiagnostics: true });
    assert.ok(md.includes("Report generated by:") && md.includes("gemini-3.8-flash"));
    const html = exportHtml(doc, style, { includeMethodology: true, includeAiDiagnostics: true });
    assert.ok(html.includes("Report generated by") && html.includes("gemini-3.8-flash"));

    // Legacy report without generationTelemetry parses cleanly without fabricating data
    const legacyRaw = { ...out.report! };
    delete (legacyRaw as Partial<Report>).generationTelemetry;
    const legacyParsed = ReportSchema.parse(legacyRaw);
    assert.equal(legacyParsed.generationTelemetry, undefined);
    return `JSON/MD/HTML persistence verified; legacy report without generationTelemetry remains valid`;
  });

  await test("V3.2.8-8: Actual vs estimated tokens stay strictly separate when provider omits usage metadata", async () => {
    const out = await withMockEnv(
      { GEMINI_API_KEY: "", GROQ_API_KEY: "gsk-v328", OPENROUTER_API_KEY: "" },
      () =>
        runResearch(
          { url: "https://acmecloud.example/", mode: "website_summary", depth: "quick", reportLength: "concise", external: false },
          () => {},
          undefined,
          {
            availabilityProbe: "skip",
            fetchPage: async () => acmePage(),
            discover: async () => ({ candidates: [], robotsChecked: false, sitemapsChecked: 0, warnings: [] }),
            fetchImpl: async () =>
              new Response(
                JSON.stringify({
                  model: "openai/gpt-oss-120b",
                  choices: [{ message: { content: JSON.stringify(mkTelemetryDraft()) }, finish_reason: "stop" }],
                  // Intentionally omit `usage`
                }),
                { status: 200, headers: { "content-type": "application/json" } },
              ),
          },
        ),
    );
    const t = out.report?.generationTelemetry;
    assert.ok(t);
    assert.equal(t.actualInputTokens, undefined, "Never fabricate actual input tokens when provider omits usage");
    assert.equal(t.actualOutputTokens, undefined);
    assert.equal(t.actualTotalTokens, undefined);
    assert.ok(t.estimatedInputTokens > 0, "Estimated input tokens must still be recorded separately");
    return `Provider omitted usage -> actualTotalTokens=undefined, estimatedInputTokens=${t.estimatedInputTokens}`;
  });

  await test("V3.2.8-9: Retry AI Analysis preserves original research provider telemetry, increments recoveryAttempts, and merges attempt history", async () => {
    // 1. Initial run collects sources via Tavily + Native Fetch/Cheerio, then AI fails on Gemini
    const first = await withMockEnv(
      { GEMINI_API_KEY: "gem-v328", GROQ_API_KEY: "", OPENROUTER_API_KEY: "" },
      () =>
        runResearch(
          { url: "https://acmecloud.example/", mode: "website_summary", depth: "quick", reportLength: "concise", external: true },
          () => {},
          undefined,
          {
            availabilityProbe: "skip",
            fetchPage: async () => acmePage(),
            discover: async () => ({ candidates: [], robotsChecked: false, sitemapsChecked: 0, warnings: [] }),
            search: async () => ({
              results: [
                mkSearch("https://tech.example/acme", "Acme Cloud Overview", "Acme Cloud launched in 2021 for managed containers."),
              ],
            }),
            fetchImpl: async () => new Response(JSON.stringify({ error: { message: "Rate limited" } }), { status: 429 }),
          },
        ),
    );
    assert.equal(first.status, "partial");
    assert.ok(first.report?.generationTelemetry);
    assert.equal(first.report!.generationTelemetry!.primaryProvider, undefined, "Failed synthesis must not claim a generator");
    assert.equal(first.report!.generationTelemetry!.researchProviders.tavilySearches >= 1, true);
    const origResearch = first.report!.generationTelemetry!.researchProviders;

    // 2. Retry AI Analysis succeeds on Groq with 0 new web/search calls
    const retried = await withMockEnv(
      { GEMINI_API_KEY: "", GROQ_API_KEY: "gsk-v328", OPENROUTER_API_KEY: "" },
      () =>
        retryReportAnalysis({ report: first.report! }, () => {}, undefined, {
          fetchImpl: async () =>
            new Response(
              JSON.stringify({
                model: "openai/gpt-oss-120b",
                choices: [{ message: { content: JSON.stringify(mkTelemetryDraft()) }, finish_reason: "stop" }],
                usage: { prompt_tokens: 640, completion_tokens: 320, total_tokens: 960 },
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            ),
        }),
    );
    assert.equal(retried.status, "completed");
    const t2 = retried.report?.generationTelemetry;
    assert.ok(t2);
    assert.equal(t2.recoveryAttempts, 1);
    assert.equal(t2.primaryProvider, "groq");
    assert.equal(t2.primaryRequestedModel, "openai/gpt-oss-120b");
    assert.equal(t2.requestsByPurpose.report_recovery, 1);
    assert.equal(t2.failedAiRequests >= 1, true, "Original failed attempt(s) must be preserved in merged history");
    assert.equal(t2.successfulAiRequests, 1);
    assert.deepEqual(t2.researchProviders, origResearch, "Original research provider telemetry must be preserved verbatim on retry");
    return `Retry preserved researchProviders (Tavily=${t2.researchProviders.tavilySearches}), recoveryAttempts=1, primary=groq`;
  });

  // =========================================================================
  // AWRA V3.2.9 — Customizable Report Presentation & Clean Documentation
  // =========================================================================
  const mkRichPresentationReport = (overrides: Partial<Report> = {}): Report =>
    ReportSchema.parse({
      id: "rpt_v329_demo",
      title: "Acme Cloud Analysis",
      researchDate: "2026-12-07T12:00:00.000Z",
      websites: ["https://acmecloud.example/"],
      mode: "company_profile",
      modeLabel: "Company Profile",
      depth: "standard",
      reportLength: "standard",
      citationStyle: "full",
      status: "complete",
      analysisStatus: "complete",
      executiveSummary: {
        text: "Acme Cloud is a managed developer hosting platform serving startups and enterprise teams.",
        claimIds: ["clm_1"],
        cites: [1],
      },
      keyFindings: [
        { id: "kf_1", text: "Acme Cloud offers managed PostgreSQL and Pro plans from $20/month.", claimIds: ["clm_1"], cites: [1] },
        { id: "kf_2", text: "Sources report different founding years for Acme Cloud.", claimIds: ["clm_2"], cites: [1, 2] },
      ],
      sections: [
        {
          id: "sec_1",
          heading: "Company Overview",
          blocks: [
            { type: "paragraph", text: "Acme Cloud delivers managed container hosting for engineering teams.", claimIds: ["clm_1"], cites: [1] },
            { type: "paragraph", text: "Public filings and press accounts cite 2020 or 2021 as the founding year.", claimIds: ["clm_2"], cites: [1, 2] },
          ],
        },
        {
          id: "sec_2",
          heading: "Financials & Market Reception",
          blocks: [
            { type: "paragraph", text: "Estimated annual revenue of $12M was mentioned without audited disclosure.", claimIds: ["clm_3"], cites: [] },
            { type: "paragraph", text: "Search snippets note strong uptime among small SaaS teams.", claimIds: ["clm_4"], cites: [3] },
          ],
        },
      ],
      claims: [
        {
          id: "clm_1",
          text: "Acme Cloud offers managed PostgreSQL and Pro plans from $20/month.",
          sourceIds: ["s1"],
          excerpts: [{ sourceId: "s1", text: "Pro plans start at $20/month with managed PostgreSQL." }],
          status: "SUPPORTED",
          kind: "fact",
          limitations: [],
        },
        {
          id: "clm_2",
          text: "Sources cite 2020 or 2021 as the founding year.",
          sourceIds: ["s1", "s2"],
          excerpts: [
            { sourceId: "s1", text: "Founded in 2021." },
            { sourceId: "s2", text: "Founded in 2020." },
          ],
          status: "CONFLICTING",
          kind: "fact",
          limitations: ["Conflicting dates reported"],
        },
        {
          id: "clm_3",
          text: "Estimated annual revenue of $12M without audited disclosure.",
          sourceIds: [],
          excerpts: [],
          status: "UNVERIFIED",
          kind: "inference",
          limitations: ["No primary financial filing"],
        },
        {
          id: "clm_4",
          text: "Search snippets note strong uptime.",
          sourceIds: ["s3"],
          excerpts: [{ sourceId: "s3", text: "Strong uptime for SaaS teams." }],
          status: "SOURCE_REPORTED",
          kind: "fact",
          limitations: [],
        },
      ],
      citations: [
        { n: 1, sourceId: "s1" },
        { n: 2, sourceId: "s2" },
        { n: 3, sourceId: "s3" },
      ],
      sources: [
        {
          id: "s1",
          n: 1,
          cited: true,
          title: "Acme Cloud Official Pricing",
          url: "https://acmecloud.example/pricing",
          canonicalUrl: "https://acmecloud.example/pricing",
          domain: "acmecloud.example",
          type: "official_website",
          statementClass: "official",
          origin: "user_provided",
          accessDate: "2026-12-07T12:00:00.000Z",
          completeness: "full_page",
          extractionMethod: "fetch_cheerio",
          excerpts: ["Pro plans start at $20/month."],
        },
        {
          id: "s2",
          n: 2,
          cited: true,
          title: "TechPress Profile of Acme Cloud",
          url: "https://techpress.example/acme",
          canonicalUrl: "https://techpress.example/acme",
          domain: "techpress.example",
          type: "news_article",
          statementClass: "independent",
          origin: "web_search",
          accessDate: "2026-12-07T12:00:00.000Z",
          completeness: "full_page",
          extractionMethod: "fetch_cheerio",
          excerpts: ["Acme Cloud was founded in 2020."],
        },
        {
          id: "s3",
          n: 3,
          cited: true,
          title: "SaaS Review Snippet",
          url: "https://reviews.example/acme",
          canonicalUrl: "https://reviews.example/acme",
          domain: "reviews.example",
          type: "independent_review",
          statementClass: "independent",
          origin: "web_search",
          accessDate: "2026-12-07T12:00:00.000Z",
          completeness: "search_snippet_only",
          extractionMethod: "search_snippet",
          excerpts: ["Strong uptime for SaaS teams."],
        },
      ],
      conflicts: [
        {
          id: "x1",
          kind: "date",
          topic: "Founding date",
          note: "Sources disagree on founding year.",
          values: [
            { value: "2021", sourceId: "s1", accessDate: "2026-12-07T12:00:00.000Z", excerpt: "Founded in 2021." },
            { value: "2020", sourceId: "s2", accessDate: "2026-12-07T12:00:00.000Z", excerpt: "Founded in 2020." },
          ],
        },
      ],
      missingInformation: ["Audited annual revenue and profitability figures are not publicly disclosed."],
      limitations: ["One review source was available as a search snippet only."],
      methodology: ["Mode: Company Profile; depth: standard. 2 full pages and 1 snippet analysed."],
      usage: {
        limits: { page: 12, search: 5, ai: 4 },
        used: { page: 3, search: 2, ai: 1 },
        pagesRetrieved: 2,
        estInputTokens: 1450,
        reportedTokens: 980,
        aiAttempts: [{ attempt: 1, provider: "gemini", model: "gemini-3.8-flash", ok: true, latencyMs: 820 }],
      },
      generationTelemetry: {
        generatedAt: "2026-12-07T12:00:00.000Z",
        totalDurationMs: 4200,
        primaryProvider: "gemini",
        primaryRequestedModel: "gemini-3.8-flash",
        primaryRespondingModel: "gemini-3.8-flash-001",
        executionOrder: ["gemini/gemini-3.8-flash"],
        contributingModels: [
          {
            provider: "gemini",
            requestedModel: "gemini-3.8-flash",
            respondingModel: "gemini-3.8-flash-001",
            purposes: ["report_synthesis"],
            successfulRequests: 1,
            failedRequests: 0,
            inputTokens: 600,
            outputTokens: 380,
            totalTokens: 980,
            estimatedInputTokens: 1450,
          },
        ],
        recoveryAttempts: 0,
        totalAiRequests: 1,
        successfulAiRequests: 1,
        failedAiRequests: 0,
        actualInputTokens: 600,
        actualOutputTokens: 380,
        actualTotalTokens: 980,
        estimatedInputTokens: 1450,
        requestsByPurpose: { report_synthesis: 1 },
        attempts: [
          {
            attempt: 1,
            provider: "gemini",
            model: "gemini-3.8-flash",
            respondingModel: "gemini-3.8-flash-001",
            purpose: "report_synthesis",
            ok: true,
            latencyMs: 820,
            inputTokens: 600,
            outputTokens: 380,
            totalTokens: 980,
            estimatedInputTokens: 1450,
          },
        ],
        researchProviders: {
          searchProvidersUsed: ["Tavily"],
          extractionProvidersUsed: ["Native Fetch", "Cheerio"],
          tavilySearches: 2,
          firecrawlSearches: 0,
          cachedSearchReuses: 0,
          nativeFetchReads: 2,
          cheerioExtractions: 2,
          jinaReaderExtractions: 0,
          firecrawlExtractions: 0,
          cachedWebsiteReads: 0,
          searchAttempts: 2,
          websiteRetrievalAttempts: 3,
          successfulPageReads: 2,
          failedPageReads: 1,
          snippetOnlyEvidence: 1,
          externalExtractionFallbacks: 0,
        },
      },
      warnings: [],
      ...overrides,
    });

  await test("V3.2.9-1: All five supplementary sections default to OFF and produce a clean default report structure", async () => {
    assert.deepEqual(DEFAULT_REPORT_APPEARANCE, {
      includeMissingInformation: false,
      includeConflictingInformation: false,
      includeResearchLimitations: false,
      includeMethodology: false,
      includeAiDiagnostics: false,
    });
    assert.deepEqual(DEFAULT_SETTINGS.reportAppearance, DEFAULT_REPORT_APPEARANCE);

    const rep = mkRichPresentationReport();
    const doc = { report: rep, hidden: [], excluded: [] };
    const style = defaultStyle("full");
    const opts = defaultExportOptions(style);

    assert.equal(opts.includeMissingInformation, false);
    assert.equal(opts.includeConflictingInformation, false);
    assert.equal(opts.includeResearchLimitations, false);
    assert.equal(opts.includeMethodology, false);
    assert.equal(opts.includeAiDiagnostics, false);
    assert.equal(opts.includeSources, true, "Sources must remain ON by default");

    const md = exportMarkdown(doc, style);
    const mdQuick = toMarkdown(doc, style);
    const html = exportHtml(doc, style);

    for (const out of [md, mdQuick, html]) {
      assert.ok(out.includes("Acme Cloud Analysis"));
      assert.ok(out.includes("Executive summary"));
      assert.ok(out.includes("Key findings"));
      assert.ok(out.includes("Company Overview"));
      assert.ok(out.includes("Sources"));
      assert.ok(!out.includes("Conflicting information"), "Conflicting information appendix must be hidden by default");
      assert.ok(!out.includes("Missing information"), "Missing information appendix must be hidden by default");
      assert.ok(!out.includes("Research limitations"), "Research limitations appendix must be hidden by default");
      assert.ok(!out.includes("Research methodology"), "Methodology appendix must be hidden by default");
      assert.ok(!out.includes("AI generation diagnostics"), "AI diagnostics appendix must be hidden by default");
    }

    // Dynamic TOC contains only main sections + Sources (no hidden supplementary headings)
    const toc = buildTocEntries(doc, opts);
    assert.deepEqual(
      toc.map((e) => e.id),
      ["section-1", "section-2", "sec-sources"],
    );
    return `Default report clean (all 5 appendices OFF, TOC=${toc.map((e) => e.id).join(",")}, Sources preserved)`;
  });

  await test("V3.2.9-2: All five toggles work independently & in combination across Markdown, HTML & TOC with zero empty headings", async () => {
    const rep = mkRichPresentationReport();
    const doc = { report: rep, hidden: [], excluded: [] };
    const baseStyle = defaultStyle("full");

    const cases: {
      flag: keyof typeof DEFAULT_REPORT_APPEARANCE;
      heading: string;
      anchor: string;
      excludedHeadings: string[];
    }[] = [
      {
        flag: "includeMissingInformation",
        heading: "Missing information",
        anchor: "sec-missing",
        excludedHeadings: ["Conflicting information", "Research limitations", "Research methodology", "AI generation diagnostics"],
      },
      {
        flag: "includeConflictingInformation",
        heading: "Conflicting information",
        anchor: "sec-conflicts",
        excludedHeadings: ["Missing information", "Research limitations", "Research methodology", "AI generation diagnostics"],
      },
      {
        flag: "includeResearchLimitations",
        heading: "Research limitations",
        anchor: "sec-limitations",
        excludedHeadings: ["Missing information", "Conflicting information", "Research methodology", "AI generation diagnostics"],
      },
      {
        flag: "includeMethodology",
        heading: "Research methodology",
        anchor: "sec-methodology",
        excludedHeadings: ["Missing information", "Conflicting information", "Research limitations", "AI generation diagnostics"],
      },
      {
        flag: "includeAiDiagnostics",
        heading: "AI generation diagnostics",
        anchor: "sec-diagnostics",
        excludedHeadings: ["Missing information", "Conflicting information", "Research limitations", "Research methodology"],
      },
    ];

    for (const c of cases) {
      const st = styleWithAppearance(baseStyle, { [c.flag]: true });
      const opts = defaultExportOptions(st);
      const md = exportMarkdown(doc, st, opts);
      const html = exportHtml(doc, st, opts);
      const toc = buildTocEntries(doc, opts);

      assert.ok(md.includes(c.heading), `Markdown must include '${c.heading}' when ${c.flag}=true`);
      assert.ok(html.includes(c.heading), `HTML must include '${c.heading}' when ${c.flag}=true`);
      assert.ok(toc.some((e) => e.id === c.anchor), `TOC must include #${c.anchor} when ${c.flag}=true`);
      for (const other of c.excludedHeadings) {
        assert.ok(!md.includes(`## ${other}`), `Markdown must NOT include '${other}' when only ${c.flag}=true`);
        assert.ok(!html.includes(`<h2>${other}`), `HTML must NOT include '${other}' when only ${c.flag}=true`);
      }
    }

    // Combination: all 5 ON together
    const allOn = styleWithAppearance(baseStyle, {
      includeMissingInformation: true,
      includeConflictingInformation: true,
      includeResearchLimitations: true,
      includeMethodology: true,
      includeAiDiagnostics: true,
    });
    const allOpts = defaultExportOptions(allOn);
    const allToc = buildTocEntries(doc, allOpts);
    assert.deepEqual(
      allToc.map((e) => e.id),
      ["section-1", "section-2", "sec-conflicts", "sec-missing", "sec-limitations", "sec-methodology", "sec-diagnostics", "sec-sources"],
    );
    const allMd = exportMarkdown(doc, allOn, allOpts);
    assert.ok(allMd.includes("gemini-3.8-flash-001"), "AI diagnostics must display actual responding model");

    // Empty data with toggles ON -> ZERO blank headings in Markdown, HTML, or TOC
    const emptyRep = mkRichPresentationReport({
      conflicts: [],
      missingInformation: [],
      limitations: [],
      methodology: [],
    });
    const emptyDoc = { report: emptyRep, hidden: [], excluded: [] };
    const emptyMd = exportMarkdown(emptyDoc, allOn, allOpts);
    const emptyToc = buildTocEntries(emptyDoc, allOpts);
    assert.ok(!emptyMd.includes("## Conflicting information"));
    assert.ok(!emptyMd.includes("## Missing information"));
    assert.ok(!emptyMd.includes("## Research limitations"));
    assert.ok(!emptyMd.includes("## Research methodology"));
    assert.ok(!emptyToc.some((e) => ["sec-conflicts", "sec-missing", "sec-limitations", "sec-methodology"].includes(e.id)));
    return `All 5 toggles verified independently, combined (8 TOC entries), and with zero blank headings on empty arrays`;
  });

  await test("V3.2.9-3: Material caveats & partial warnings remain visible inline when all 5 appendices are OFF, without deleting metadata", async () => {
    const rep = mkRichPresentationReport({
      status: "partial",
      analysisStatus: "partial_analysis",
      partialReason: "One tail section could not complete",
      coverageStatus: "limited",
      evidenceMatrix: [
        {
          objectiveId: "obj_fin",
          objective: "Audited financial revenue breakdown",
          priority: "high",
          questions: ["What is audited revenue?"],
          sectionMapping: ["Financials & Market Reception"],
          sourceIds: [],
          passageIds: [],
          extractedDates: [],
          extractedNumbers: [],
          quotations: [],
          conflictingEvidence: [],
          coverage: "uncovered",
          unansweredQuestions: ["What is audited revenue?"],
        },
      ],
    });
    const doc = { report: rep, hidden: [], excluded: [] };
    const cleanStyle = defaultStyle("full"); // all 5 OFF

    assert.deepEqual(inlineCaveatsForClaims(rep, ["clm_2"]), ["Conflicting sources on Founding date"]);
    assert.deepEqual(inlineCaveatsForClaims(rep, ["clm_3"]), ["Unverified"]);
    assert.deepEqual(inlineCaveatsForClaims(rep, ["clm_4"]), ["Based on search snippet only"]);
    assert.deepEqual(inlineCaveatsForClaims(rep, ["clm_1"]), []); // Verified full-page claim stays uncluttered!

    const notes = materialUncertaintyNotes(rep, resolveReportAppearance(cleanStyle));
    assert.ok(notes.some((n) => /Limited public evidence/i.test(n)));
    assert.ok(notes.some((n) => /Unsupported research objective/i.test(n) && n.includes("Audited financial revenue breakdown")));

    const md = exportMarkdown(doc, cleanStyle);
    const html = exportHtml(doc, cleanStyle);
    for (const out of [md, html]) {
      assert.ok(out.includes("Partial report"), "Partial report warning must never disappear");
      assert.ok(out.includes("Conflicting sources on Founding date"), "Conflicting date caveat must stay beside finding");
      assert.ok(out.includes("Unverified"), "Unverified financial caveat must stay beside finding");
      assert.ok(out.includes("Based on search snippet only"), "Snippet-only caveat must stay beside finding");
      assert.ok(out.includes("Audited financial revenue breakdown"), "Uncovered high-priority objective caveat must stay visible");
      assert.ok(!out.includes("## AI generation diagnostics"), "Operational diagnostics appendix stays hidden");
    }

    // Underlying transparency data and report status remain 100% untouched
    assert.equal(rep.status, "partial");
    assert.equal(rep.conflicts.length, 1);
    assert.equal(rep.missingInformation.length, 1);
    assert.equal(rep.limitations.length, 1);
    assert.equal(rep.methodology.length, 1);
    assert.equal(rep.generationTelemetry?.primaryRespondingModel, "gemini-3.8-flash-001");
    return `Inline caveats (conflict, unverified, snippet-only, uncovered objective, partial warning) preserved with 0 metadata loss`;
  });

  await test("V3.2.9-4: Preferences persist across reloads, migrate pre-V3.2.9 settings without reset, and support per-report overrides", async () => {
    await withMockLocalStorage(async () => {
      // 1. Pre-V3.2.9 stored user preferences (no reportAppearance field, old includeMethodology: true)
      globalThis.window.localStorage.setItem(
        "awra:settings:v1",
        JSON.stringify({
          defaultMode: "brand",
          defaultDepth: "deep",
          defaultTemplate: "academic",
          exportPrefs: {
            format: "markdown",
            includeSummary: true,
            includeToc: false,
            includeMethodology: true,
            includeSources: false,
            orgName: "Acme Research Group",
          },
        }),
      );
      const migrated = loadSettings();
      assert.equal(migrated.defaultMode, "brand", "Must not reset existing user defaultMode");
      assert.equal(migrated.defaultDepth, "deep", "Must not reset existing user defaultDepth");
      assert.equal(migrated.defaultTemplate, "academic", "Must not reset existing user defaultTemplate");
      assert.equal(migrated.exportPrefs.orgName, "Acme Research Group", "Must not reset existing orgName");
      assert.equal(migrated.exportPrefs.includeSources, false, "Must not reset existing includeSources");
      assert.deepEqual(migrated.reportAppearance, DEFAULT_REPORT_APPEARANCE, "New reportAppearance defaults all 5 OFF on migration");

      // 2. Save user appearance preference and verify persistence across reload
      saveSettings({ reportAppearance: { ...DEFAULT_REPORT_APPEARANCE, includeResearchLimitations: true } });
      const reloaded = loadSettings();
      assert.equal(reloaded.reportAppearance.includeResearchLimitations, true);
      assert.equal(reloaded.reportAppearance.includeAiDiagnostics, false);
      assert.equal(reloaded.defaultTemplate, "academic");

      // 3. Per-report override round-trips through JSON export/import independently from global settings
      const rep = mkRichPresentationReport();
      const doc = { report: rep, hidden: [], excluded: [] };
      const overrideStyle = styleWithAppearance(defaultStyle("full", reloaded.reportAppearance), {
        includeResearchLimitations: false,
        includeConflictingInformation: true,
      });
      const jsonText = exportJson(doc, overrideStyle, defaultExportOptions(overrideStyle));
      const imported = parseImportedJson(jsonText);
      assert.equal(imported.style?.showConflicts, true, "Per-report showConflicts override must persist");
      assert.equal(imported.style?.showLimitations, false, "Per-report showLimitations override must persist");
      assert.equal(loadSettings().reportAppearance.includeResearchLimitations, true, "Global default remains unchanged");

      // 4. Legacy report bundle without showMissing/showConflicts/etc. parses cleanly and inherits user defaults
      const legacyBundle = JSON.parse(jsonText);
      delete legacyBundle.style.showMissing;
      delete legacyBundle.style.showConflicts;
      delete legacyBundle.style.showLimitations;
      delete legacyBundle.style.showMethodology;
      delete legacyBundle.style.showDiagnostics;
      const parsedLegacy = parseImportedJson(JSON.stringify(legacyBundle));
      const resolvedLegacy = resolveReportAppearance(parsedLegacy.style, reloaded.reportAppearance);
      assert.equal(resolvedLegacy.includeResearchLimitations, true);
      assert.equal(resolvedLegacy.includeConflictingInformation, false);
    });
    return `Migration preserved existing prefs, global persistence verified, per-report overrides & legacy bundles compatible`;
  });

  await test("V3.2.9-5: End-to-end PDF export strictly respects all 5 toggles, dynamic TOC & inline caveats (0 external calls)", async () => {
    const rep = mkRichPresentationReport();
    const doc = { report: rep, hidden: [], excluded: [] };
    const fontDir = path.resolve(process.cwd(), "public/fonts");

    // 1. Default clean PDF (all 5 supplementary toggles OFF)
    const defaultSt = defaultStyle("full");
    const defaultPdfBlob = await generatePdfBlob(doc, defaultSt, defaultExportOptions(defaultSt), fontDir);
    const defaultBuf = new Uint8Array(await defaultPdfBlob.arrayBuffer());
    const defaultPdfExtracted = await extractPdfText(defaultBuf, { mergePages: true });
    const defaultText = String(defaultPdfExtracted.text ?? "");
    assert.ok(defaultText.includes("Acme Cloud Analysis"));
    assert.ok(defaultText.includes("Executive summary"));
    assert.ok(defaultText.includes("Key findings"));
    assert.ok(defaultText.includes("Company Overview"));
    assert.ok(defaultText.includes("Source appendix"));
    assert.ok(defaultText.includes("Conflicting sources on Founding date"), "Inline conflict caveat must remain in clean PDF");
    assert.ok(defaultText.includes("Unverified"), "Inline unverified caveat must remain in clean PDF");
    assert.ok(defaultText.includes("Based on search snippet only"), "Inline snippet-only caveat must remain in clean PDF");
    assert.ok(!defaultText.includes("Conflicting information"), "Hidden Conflicting information appendix must not appear in PDF");
    assert.ok(!defaultText.includes("Missing information"), "Hidden Missing information appendix must not appear in PDF");
    assert.ok(!defaultText.includes("Research limitations"), "Hidden Research limitations appendix must not appear in PDF");
    assert.ok(!defaultText.includes("Research methodology"), "Hidden Methodology appendix must not appear in PDF");
    assert.ok(!defaultText.includes("AI generation diagnostics"), "Hidden AI diagnostics appendix must not appear in PDF");

    // 2. Full PDF (all 5 supplementary toggles ON)
    const allOnSt = styleWithAppearance(defaultSt, {
      includeMissingInformation: true,
      includeConflictingInformation: true,
      includeResearchLimitations: true,
      includeMethodology: true,
      includeAiDiagnostics: true,
    });
    const allPdfBlob = await generatePdfBlob(doc, allOnSt, defaultExportOptions(allOnSt), fontDir);
    const allBuf = new Uint8Array(await allPdfBlob.arrayBuffer());
    const allPdfExtracted = await extractPdfText(allBuf, { mergePages: true });
    const allText = String(allPdfExtracted.text ?? "");
    assert.ok(allText.includes("Conflicting information"));
    assert.ok(allText.includes("Missing information"));
    assert.ok(allText.includes("Research limitations"));
    assert.ok(allText.includes("Research methodology"));
    assert.ok(allText.includes("AI generation diagnostics"));
    assert.ok(allText.includes("gemini-3.8-flash-001"));
    assert.ok(allText.length > defaultText.length, "Full PDF with appendices should contain more extracted text");
    return `Real PDF verified (clean=${defaultText.length} chars, full=${allText.length} chars, inline caveats & toggles matched)`;
  });

  // =========================================================================
  // AWRA V3.3.0 — Research Intelligence & Report Quality Overhaul (Offline Benchmarks A–G)
  // =========================================================================
  await test("V3.3.0 Extraction & Locale Dedup: Strips locale params, collapses localized variants, and separates community wikis from corporate pages", () => {
    assert.equal(normalizeUrl("https://www.fandom.com/about?uselang=de&utm_source=x"), "https://fandom.com/about");
    assert.equal(isNonTargetLocaleUrl("https://es.fandom.com/wiki/Home"), true);
    assert.equal(isNonTargetLocaleUrl("https://fandom.com/de/about"), true);
    assert.equal(isNonTargetLocaleUrl("https://fandom.com/about?hl=fr"), true);
    assert.equal(isNonTargetLocaleUrl("https://fandom.com/about"), false);
    assert.equal(
      canonicalPageEquivalenceKey("https://es.fandom.com/about"),
      canonicalPageEquivalenceKey("https://www.fandom.com/de/about?lang=de"),
    );
    const fandomEntity = [resolveEntityInfo("https://fandom.com/")];
    const fanWiki = classifySourceOwnership("https://basketball.fandom.com/wiki/Michael_Jordan", fandomEntity, {
      title: "Michael Jordan | Basketball Wiki",
    });
    assert.equal(fanWiki.ownership, "COMMUNITY_CONTENT", "User-created fan wiki subdomain must NOT be classified as TARGET_OFFICIAL");
    const corpAbout = classifySourceOwnership("https://about.fandom.com/", fandomEntity, { title: "About Fandom" });
    assert.equal(corpAbout.ownership, "TARGET_OFFICIAL");
    return `Locale normalization, equivalence collapsing, and fan-wiki vs corporate ownership verified`;
  });

  await test("V3.3.0 Custom Objective Relevance: Ambiguous proper noun ('Michael Jordan' on Fandom) requests clarification without assuming corporate relation", () => {
    const planAmbig = buildPlan({
      url: "https://fandom.com/",
      mode: "swot",
      depth: "quick",
      reportLength: "concise",
      question: "Michael Jordan",
    });
    assert.ok(planAmbig.objectiveClarifications && planAmbig.objectiveClarifications.length === 1, "Must detect ambiguous unrelated proper noun");
    const clar = planAmbig.objectiveClarifications[0];
    assert.equal(clar.objectiveText, "Michael Jordan");
    assert.ok(clar.suggestedInterpretations.some((s) => /presence.*Fandom/i.test(s)));
    assert.ok(clar.suggestedInterpretations.some((s) => /wiki page/i.test(s)));
    assert.ok(clar.suggestedInterpretations.some((s) => /separately/i.test(s)));
    assert.ok(
      planAmbig.searchQueries.every((q) => !/company\s+Michael Jordan/i.test(q)),
      "Must NEVER assume a corporate relationship like 'Fandom company Michael Jordan'",
    );
    assert.ok(
      planAmbig.searchQueries.some((q) => /opportunities|threats/i.test(q)),
      "Core SWOT external query must not be crowded out by an unclarified ambiguous objective on Quick depth",
    );

    // Normal research objectives MUST NOT trigger false clarification prompts
    const normalPlan = buildPlan({
      url: "https://youtube.com/",
      mode: "custom",
      depth: "quick",
      question: "Daily active users and advertising revenue",
    });
    assert.equal(normalPlan.objectiveClarifications, undefined, "Normal research dimensions must not trigger false ambiguity warnings");
    const directCheck = detectAmbiguousObjectives(normalPlan.objectives ?? [], normalPlan.targetEntities![0]);
    assert.equal(directCheck.length, 0);
    return `Ambiguous objective flagged with 4 wiki-aware interpretations; normal objectives untouched`;
  });

  await test("V3.3.0 Benchmark A: Fandom SWOT Analysis (Quick/Concise, ad-funded entity, blocked primary pivot, all 4 SWOT quadrants + matrix)", async () => {
    // 1. Entity-aware planning check (no hardcoded Fandom facts — general ad-funded platform inference)
    assert.equal(inferEntityType({ domain: "fandom.com" }), "ad_funded_platform");
    const plan = buildPlan({ url: "https://fandom.com/", mode: "swot", depth: "quick", reportLength: "concise", external: true });
    for (const reqSec of ["Entity and Market Context", "Strengths", "Weaknesses", "Opportunities", "Threats", "SWOT Summary Matrix", "Strategic Implications", "Conclusion"]) {
      assert.ok(plan.sections.includes(reqSec), `Quick SWOT must preserve mandatory section '${reqSec}'`);
    }
    assert.ok(plan.topics.some((t) => /advertising|ad load|community/i.test(t)), "Ad-funded platform SWOT must investigate ad/community dynamics");
    assert.ok(!plan.topics.some((t) => /credit\/quota|free-tier adoption|enterprise tiers/i.test(t)), "Must NOT inject irrelevant SaaS pricing objectives");
    assert.equal(plan.searchQueries.length, 2, "Quick budget allows 2 searches");
    assert.ok(plan.searchQueries.some((q) => /strengths|weaknesses/i.test(q)), "Query 1 covers internal SWOT");
    assert.ok(plan.searchQueries.some((q) => /opportunities|threats/i.test(q)), "Query 2 covers external SWOT");

    // 2. End-to-end mocked replay: fandom.com blocked (403) + locale duplicates -> pivots to accessible independent sources!
    const attemptedUrls: string[] = [];
    const out = await withMockEnv({ GEMINI_API_KEY: "gem-v330" }, () =>
      runResearch(
        { url: "https://fandom.com/", mode: "swot", depth: "quick", reportLength: "concise", external: true, pdf: false, citation: "full" },
        () => {},
        undefined,
        {
          availabilityProbe: "skip",
          fetchPage: async (u) => {
            attemptedUrls.push(u);
            if (new URL(u).hostname.replace(/^www\./, "") === "fandom.com") {
              const err = new Error("Website returned HTTP 403");
              throw Object.assign(err, { code: "WEBSITE_INACCESSIBLE", opts: { status: 403 } });
            }
            if (u.includes("reuters.com")) {
              return mkPage(
                u,
                "Media & Wiki Platform Monetization Analysis — Reuters",
                "Fandom operates an advertising-funded entertainment and gaming wiki network owned by TPG since 2018, reaching hundreds of millions of monthly visitors via search discovery. Independent coverage highlights strong organic traffic scale alongside advertiser targeting and brand partnership expansion opportunities.",
              );
            }
            return mkPage(
              u,
              "Community Wiki UX & Rival Alternatives — The Verge",
              "Readers and volunteer wiki editors have criticized intrusive ad load and layout clutter on Fandom, prompting several major gaming communities to migrate to independent wiki hosts such as Wiki.gg and Miraheze. Rising AI search summaries also threaten ad-supported referral traffic.",
            );
          },
          discover: async () => ({ candidates: [], robotsChecked: false, sitemapsChecked: 0, warnings: [] }),
          search: async (q) => ({
            results: /opportunities|threats/i.test(q)
              ? [
                  mkSearch("https://es.fandom.com/about", "Acerca de Fandom", "Localized Spanish duplicate."),
                  mkSearch("https://fandom.com/de/about?uselang=de", "Uber Fandom", "Localized German duplicate."),
                  mkSearch("https://theverge.com/fandom-wiki-alternatives-ad-load", "Community Wiki UX & Rival Alternatives — The Verge", "Volunteer editors cite heavy ad load and migrate to independent alternatives like Wiki.gg while AI search threatens referral traffic."),
                ]
              : [
                  mkSearch("https://fandom.com/about", "About Fandom", "Blocked apex page."),
                  mkSearch("https://reuters.com/media/fandom-tpg-advertising-reach", "Media & Wiki Platform Monetization Analysis — Reuters", "TPG-backed ad-funded wiki platform with broad search reach and advertiser partnership opportunities."),
                ],
          }),
          fetchImpl: async () =>
            geminiJsonRes({
              title: "Fandom SWOT Analysis",
              executiveSummary: {
                text: "Based on independent reporting (direct access to fandom.com returned HTTP 403), Fandom combines large search-driven audience scale with advertising monetization, but faces internal ad-load and volunteer-retention weaknesses alongside external threats from independent wiki alternatives and AI search summaries.",
                claimRefs: ["c1", "c2"],
              },
              keyFindings: [
                { text: "Fandom operates an ad-funded wiki network backed by TPG (2018), relying on high-volume search discovery for audience reach.", claimRefs: ["c1"] },
                { text: "Heavy ad load and clutter have triggered volunteer editor migrations to rivals like Wiki.gg and Miraheze, while AI search summaries threaten referral traffic.", claimRefs: ["c2"] },
              ],
              sections: [
                { heading: "Entity and Market Context", blocks: [{ type: "paragraph", text: "Fandom is an advertising-funded entertainment and gaming wiki network backed by TPG since 2018 that relies on search discovery and volunteer-contributed wikis.", claimRefs: ["c1"] }] },
                { heading: "Strengths", blocks: [{ type: "paragraph", text: "Internal advantages include large search-driven monthly audience reach across entertainment and gaming communities, which underpins its advertising inventory.", claimRefs: ["c1"] }] },
                { heading: "Weaknesses", blocks: [{ type: "paragraph", text: "Internal constraints documented by The Verge include heavy advertising load, layout clutter, and friction with volunteer wiki editors.", claimRefs: ["c2"] }] },
                { heading: "Opportunities", blocks: [{ type: "paragraph", text: "External growth levers noted in independent coverage include targeted entertainment advertising and brand partnerships leveraging audience reach.", claimRefs: ["c1"] }] },
                { heading: "Threats", blocks: [{ type: "paragraph", text: "External competitive threats include gaming communities migrating to independent hosts such as Wiki.gg and Miraheze, plus referral traffic erosion from AI search summaries.", claimRefs: ["c2"] }] },
                {
                  heading: "SWOT Summary Matrix",
                  blocks: [
                    {
                      type: "table",
                      caption: "Fandom SWOT Overview",
                      columns: ["Category", "Key Documented Factor", "Business Relevance"],
                      rows: [
                        { cells: ["Strengths", "Large search-driven audience reach across gaming/entertainment wikis", "Drives ad inventory scale"], claimRefs: ["c1"] },
                        { cells: ["Weaknesses", "Intrusive ad load and volunteer editor dissatisfaction", "Risks content quality and contributor churn"], claimRefs: ["c2"] },
                        { cells: ["Opportunities", "Advertiser targeting and entertainment brand partnerships", "Higher-margin ad monetization"], claimRefs: ["c1"] },
                        { cells: ["Threats", "Independent wiki forks (Wiki.gg, Miraheze) and AI search summaries", "Erodes traffic and community lock-in"], claimRefs: ["c2"] },
                      ],
                      claimRefs: ["c1", "c2"],
                    },
                  ],
                },
                { heading: "Strategic Implications", blocks: [{ type: "paragraph", text: "Analytical interpretation: balancing ad density against reader and volunteer-editor retention appears critical to defending traffic against independent wiki alternatives.", claimRefs: ["c1", "c2"] }] },
                { heading: "Conclusion", blocks: [{ type: "paragraph", text: "While direct homepage retrieval was unavailable, independent coverage establishes clear ad-scale strengths offset by UX/editor friction and rival wiki threats.", claimRefs: ["c1", "c2"] }] },
              ],
              claims: [
                { ref: "c1", text: "Fandom operates a TPG-backed (2018) advertising-funded wiki network with large search-driven reach and advertiser partnership opportunities.", evidenceIds: ["e1"], kind: "fact", conflict: false },
                { ref: "c2", text: "Volunteer editors have criticized heavy ad load and migrated to Wiki.gg and Miraheze, while AI search summaries threaten referral traffic.", evidenceIds: ["e2"], kind: "fact", conflict: false },
              ],
              missingInformation: ["Official fandom.com homepage returned HTTP 403 and could not be read directly."],
              conflicts: [],
            }),
        },
      ),
    );
    assert.equal(out.status, "completed", `Benchmark A failed: ${JSON.stringify(out.report?.qualityGate?.mandatoryFailures)}`);
    assert.ok(!attemptedUrls.some((u) => /es\.fandom\.com|\/de\/|uselang=de/.test(u)), "Must never waste retrieval slots on localized duplicates");
    assert.ok(attemptedUrls.some((u) => u.includes("reuters.com")) && attemptedUrls.some((u) => u.includes("theverge.com")), "Must pivot to accessible independent full pages");
    assert.equal(out.report!.usage.pagesRetrieved >= 2, true, "Must successfully read independent full pages instead of 0/5");
    assert.equal(out.report!.qualityGate?.passed, true);
    return `Fandom SWOT completed with all 4 quadrants + matrix, ${out.report!.usage.pagesRetrieved} full pages read, 0 locale waste, score ${out.report!.qualityGate!.score}/100`;
  });

  await test("V3.3.0 Benchmark B, C, D, E: Mode-specific structures & entity-aware planning across Brand (GitHub), Product (Gamma), Custom (YouTube), Trust (Britannica)", async () => {
    // Benchmark B: GitHub Brand Analysis with founders
    const ghPlan = buildPlan({
      url: "https://github.com/",
      mode: "brand",
      depth: "standard",
      question: "Identify founders, founding history, and ownership changes",
    });
    assert.equal(ghPlan.targetEntities?.[0].entityType, "saas_company");
    assert.ok(ghPlan.sections.some((s) => /Visual Identity/i.test(s)));
    assert.ok(ghPlan.sections.some((s) => /Product Ecosystem/i.test(s)));
    assert.ok(ghPlan.sections.some((s) => /Customer Perception/i.test(s)));
    assert.ok(ghPlan.topics.some((t) => /founders/i.test(t)) && ghPlan.topics.some((t) => /Brand Identity/i.test(t)));

    // Benchmark C: Gamma Product & Pricing Analysis
    const gammaPlan = buildPlan({ url: "https://gamma.app/", mode: "product_pricing", depth: "quick" });
    assert.equal(gammaPlan.targetEntities?.[0].entityType, "saas_company");
    for (const sec of ["Product Overview", "Features and Capabilities", "Pricing and Commercial Model", "Strengths", "Limitations", "Alternatives", "Overall Assessment"]) {
      assert.ok(gammaPlan.sections.includes(sec), `Gamma Quick Product Analysis must include '${sec}'`);
    }

    // Benchmark D: YouTube Custom Research (question-driven structure)
    const ytPlan = buildPlan({
      url: "https://youtube.com/",
      mode: "custom",
      depth: "standard",
      question: "Daily active users and creator revenue split; competitive response to TikTok Shorts",
    });
    assert.equal(ytPlan.targetEntities?.[0].entityType, "ad_funded_platform");
    assert.ok(ytPlan.sections.some((s) => /Daily active users/i.test(s)), "Custom Research must build sections directly from user questions");
    assert.ok(ytPlan.sections.some((s) => /TikTok Shorts/i.test(s)), "Custom Research must split multi-part user questions into distinct sections");

    // Benchmark E: Britannica Website Trust Analysis (media_publisher entity + Trust structure)
    const britPlan = buildPlan({ url: "https://www.britannica.com/", mode: "trust", depth: "standard" });
    assert.equal(britPlan.targetEntities?.[0].entityType, "media_publisher");
    for (const sec of ["Website Ownership", "Publisher Credibility", "Content Transparency", "Source Quality", "Commercial Disclosures", "Security Indicators", "Reputation", "Risks and Limitations", "Overall Assessment"]) {
      assert.ok(britPlan.sections.includes(sec), `Trust Analysis must include '${sec}'`);
    }
    assert.ok(britPlan.topics.some((t) => /editorial standards|fact-checking/i.test(t)), "Media publisher Trust Analysis must investigate editorial standards");
    return `Verified entity types & mandatory structures for GitHub Brand, Gamma Product, YouTube Custom, and Britannica Trust`;
  });

  await test("V3.3.0 Benchmark F: 100% snippet-only research cannot be marked comprehensive PASS and surfaces explicit coverage limitations", async () => {
    const out = await withMockEnv({ GEMINI_API_KEY: "gem-v330" }, () =>
      runResearch(
        { url: "https://opaque-site.example/", mode: "company_profile", depth: "quick", reportLength: "concise", external: true, pdf: false },
        () => {},
        undefined,
        {
          availabilityProbe: "skip",
          fetchPage: async () => {
            const err = new Error("HTTP 403 Forbidden");
            throw Object.assign(err, { code: "WEBSITE_INACCESSIBLE", opts: { status: 403 } });
          },
          discover: async () => ({ candidates: [], robotsChecked: false, sitemapsChecked: 0, warnings: [] }),
          search: async () => ({
            results: [
              mkSearch("https://directory.example/opaque-site", "Opaque Site Listing", "Opaque Site provides regional logistics tools in Ohio according to a brief directory snippet."),
            ],
          }),
          fetchImpl: async () =>
            geminiJsonRes({
              title: "Opaque Site Profile (Snippet-Only Coverage)",
              executiveSummary: { text: "Direct pages could not be retrieved; a single directory snippet describes Opaque Site as a regional logistics tool provider in Ohio.", claimRefs: ["c1"] },
              keyFindings: [{ text: "Only one search snippet was retrievable, describing regional logistics tools in Ohio.", claimRefs: ["c1"] }],
              sections: [
                { heading: "Company Overview", blocks: [{ type: "paragraph", text: "A single search snippet identifies Opaque Site as a regional logistics tool provider in Ohio; full pages could not be read.", claimRefs: ["c1"] }] },
              ],
              claims: [{ ref: "c1", text: "A directory snippet describes Opaque Site as a regional logistics tool provider in Ohio.", evidenceIds: ["e1"], kind: "fact", conflict: false }],
              missingInformation: ["No full webpages could be retrieved; founders, pricing, and competitors are unavailable."],
              conflicts: [],
            }),
        },
      ),
    );
    assert.ok(out.report);
    assert.equal(out.report!.coverageStatus, "limited", "All-snippet report must have coverageStatus='limited'");
    assert.ok(out.report!.limitations.some((l) => /No full webpages could be retrieved/i.test(l)));
    assert.equal(out.report!.qualityGate?.passed, false, "All-snippet report must NOT receive comprehensive PASS");
    assert.equal(out.report!.qualityGate?.verdict, "PARTIAL");
    assert.ok((out.report!.qualityGate?.score ?? 100) <= 74, "All-snippet score must be capped below 80");
    return `All-snippet report honestly flagged limited & PARTIAL (score=${out.report!.qualityGate!.score}/100)`;
  });

  await test("V3.3.0 Benchmark G: Deliberately incomplete SWOT triggers bounded targeted recovery; unrecovered incomplete SWOT fails mandatory quality gate", async () => {
    // Part 1: Initial SWOT omits Opportunities & Threats -> automatic targeted continuation recovers them!
    let aiCall = 0;
    const recovered = await withMockEnv({ GEMINI_API_KEY: "gem-v330" }, () =>
      runResearch(
        { url: "https://acmecloud.example/", mode: "swot", depth: "quick", reportLength: "concise", external: false, pdf: false },
        () => {},
        undefined,
        {
          availabilityProbe: "skip",
          fetchPage: async () => acmePage(),
          discover: async () => ({ candidates: [], robotsChecked: false, sitemapsChecked: 0, warnings: [] }),
          fetchImpl: async () => {
            aiCall++;
            if (aiCall === 1) {
              // Deliberately incomplete SWOT (missing Opportunities & Threats!)
              return geminiJsonRes({
                title: "Acme Cloud SWOT Analysis",
                executiveSummary: { text: "Acme Cloud offers managed PostgreSQL and Pro hosting from $20/month.", claimRefs: ["c1"] },
                keyFindings: [{ text: "Transparent $20/month Pro pricing and managed PostgreSQL.", claimRefs: ["c1"] }],
                sections: [
                  { heading: "Entity and Market Context", blocks: [{ type: "paragraph", text: "Acme Cloud is a managed cloud hosting platform launched in 2021.", claimRefs: ["c1"] }] },
                  { heading: "Strengths", blocks: [{ type: "paragraph", text: "Managed containers and automated PostgreSQL backups starting at $20/month.", claimRefs: ["c1"] }] },
                  { heading: "Weaknesses", blocks: [{ type: "paragraph", text: "Enterprise contract pricing is not publicly listed on the homepage.", claimRefs: ["c1"] }] },
                ],
                claims: [{ ref: "c1", text: "Acme Cloud launched in 2021 offering managed containers, PostgreSQL backups, and $20/month Pro workspaces.", evidenceIds: ["e1"], kind: "fact", conflict: false }],
                missingInformation: [],
                conflicts: [],
              });
            }
            // Continuation batch supplies the missing SWOT quadrants + matrix!
            return geminiJsonRes({
              title: "Acme Cloud SWOT Analysis",
              executiveSummary: { text: "", claimRefs: [] },
              keyFindings: [],
              sections: [
                { heading: "Opportunities", blocks: [{ type: "paragraph", text: "Expansion across mid-market engineering teams seeking custom Enterprise contracts (limited external market data in single-page run).", claimRefs: ["b_c1"] }] },
                { heading: "Threats", blocks: [{ type: "paragraph", text: "No external competitor sources were collected in this official-only run; competitive market threats remain a documented evidence gap.", claimRefs: ["b_c1"] }] },
                {
                  heading: "SWOT Summary Matrix",
                  blocks: [
                    {
                      type: "table",
                      caption: "Acme Cloud SWOT Matrix",
                      columns: ["Quadrant", "Summary"],
                      rows: [
                        { cells: ["Strengths", "Managed PostgreSQL & $20/mo Pro tier"], claimRefs: ["b_c1"] },
                        { cells: ["Weaknesses", "Undisclosed Enterprise contract pricing"], claimRefs: ["b_c1"] },
                        { cells: ["Opportunities", "Enterprise team expansion"], claimRefs: ["b_c1"] },
                        { cells: ["Threats", "External competitive landscape not retrieved"], claimRefs: ["b_c1"] },
                      ],
                      claimRefs: ["b_c1"],
                    },
                  ],
                },
                { heading: "Strategic Implications", blocks: [{ type: "paragraph", text: "Analytical interpretation: publishing clearer Enterprise tier benchmarks could support upmarket conversion.", claimRefs: ["b_c1"] }] },
                { heading: "Conclusion", blocks: [{ type: "paragraph", text: "Acme Cloud demonstrates clear managed hosting strengths with documented external-evidence limits.", claimRefs: ["b_c1"] }] },
              ],
              claims: [{ ref: "b_c1", text: "Acme Cloud offers custom Enterprise contracts alongside $20/month Pro workspaces.", evidenceIds: ["e1"], kind: "fact", conflict: false }],
              missingInformation: ["External competitor and market threat sources were not enabled."],
              conflicts: [],
            });
          },
        },
      ),
    );
    assert.equal(aiCall, 2, "Must trigger bounded targeted continuation when Opportunities/Threats are missing");
    assert.ok(recovered.report!.sections.some((s) => /Opportunities/i.test(s.heading)));
    assert.ok(recovered.report!.sections.some((s) => /Threats/i.test(s.heading)));
    assert.equal(recovered.report!.qualityGate?.passed, true);

    // Part 2: Direct quality gate check on an unrecovered incomplete SWOT (missing Opportunities & Threats) -> MUST FAIL/PARTIAL!
    const incompleteSwot = mkRichPresentationReport({
      mode: "swot",
      modeLabel: "SWOT Analysis",
      sections: [
        { id: "s1", heading: "Strengths", blocks: [{ type: "paragraph", text: "Strong product offering.", claimIds: ["clm_1"], cites: [1] }] },
        { id: "s2", heading: "Weaknesses", blocks: [{ type: "paragraph", text: "Limited disclosures.", claimIds: ["clm_1"], cites: [1] }] },
      ],
    });
    const swotPlan = buildPlan({ url: "https://acmecloud.example/", mode: "swot", depth: "quick" });
    const gate = evaluateReportQualityGate({
      report: incompleteSwot,
      plan: swotPlan,
      sources: [],
      passages: [],
      evidenceMatrix: [],
    });
    assert.equal(gate.passed, false, "SWOT missing Opportunities & Threats MUST NEVER pass quality gate");
    assert.ok(
      gate.mandatoryFailures.some((f) => f.includes("MANDATORY_MODE_SECTION_MISSING") && f.includes("Opportunities") && f.includes("Threats")),
      `Expected MANDATORY_MODE_SECTION_MISSING for Opportunities & Threats, got: ${JSON.stringify(gate.mandatoryFailures)}`,
    );
    return `Bounded recovery completed missing SWOT quadrants (2 AI calls); unrecovered incomplete SWOT rejected (${gate.verdict}, ${gate.score}/100)`;
  });

  await test("V3.3.0.1 Fix 1: Quick depth Gemini 503 on availability probe pivots to Groq on attempt 2/2 (no budget starvation)", async () => {
    const called: string[] = [];
    const out = await withMockEnv(
      { GEMINI_API_KEY: "gem-k", GROQ_API_KEY: "gsk_mock", OPENROUTER_API_KEY: "sk-or-v1-mock" },
      () =>
        runResearch(
          { url: "https://fandom.com/", mode: "swot", depth: "quick", reportLength: "concise", external: false, pdf: false },
          () => {},
          undefined,
          {
            availabilityProbe: "always",
            fetchPage: async (u) =>
              mkPage(
                u,
                "Fandom | Entertainment & Gaming Wiki Platform",
                "Fandom operates an ad-funded entertainment and gaming wiki network serving 350 million monthly users across 250,000 community-edited wikis. Readers and volunteer editors frequently criticize heavy display ad density while independent wiki forks such as wiki.gg and AI search overviews threaten referral traffic.",
              ),
            discover: async () => ({ candidates: [], robotsChecked: true, sitemapsChecked: 0, warnings: [] }),
            fetchImpl: async (url) => {
              const s = String(url);
              called.push(s);
              if (s.includes("generativelanguage.googleapis.com")) {
                return new Response(
                  JSON.stringify({ error: { status: "UNAVAILABLE", message: "This model is currently experiencing high demand." } }),
                  { status: 503, headers: { "content-type": "application/json" } },
                );
              }
              assert.ok(s.includes("api.groq.com"), `Expected Groq on attempt 2/2, got ${s}`);
              return new Response(
                JSON.stringify({
                  model: "openai/gpt-oss-120b",
                  choices: [
                    {
                      message: {
                        content: JSON.stringify({
                          title: "Fandom SWOT Analysis",
                          executiveSummary: { text: "Fandom combines 350M monthly user reach with ad-load and wiki-fork challenges.", claimRefs: ["c1"] },
                          keyFindings: [{ text: "Ad-funded wiki network serving 350 million monthly users across 250,000 wikis.", claimRefs: ["c1"] }],
                          sections: [
                            { heading: "Executive Summary", blocks: [{ type: "paragraph", text: "Fandom serves 350 million monthly users across 250,000 community-edited wikis.", claimRefs: ["c1"] }] },
                            { heading: "Company / Entity Overview", blocks: [{ type: "paragraph", text: "Ad-funded entertainment and gaming wiki platform.", claimRefs: ["c1"] }] },
                            { heading: "Strengths", blocks: [{ type: "paragraph", text: "Massive audience scale of 350 million monthly users across 250,000 wikis.", claimRefs: ["c1"] }] },
                            { heading: "Weaknesses", blocks: [{ type: "paragraph", text: "Heavy display ad density drives reader and volunteer editor friction.", claimRefs: ["c1"] }] },
                            { heading: "Opportunities", blocks: [{ type: "paragraph", text: "Entertainment brand partnerships leveraging 350 million monthly users.", claimRefs: ["c1"] }] },
                            { heading: "Threats", blocks: [{ type: "paragraph", text: "Independent wiki forks such as wiki.gg and AI search overviews threaten referral traffic.", claimRefs: ["c1"] }] },
                            {
                              heading: "SWOT Summary Matrix",
                              blocks: [
                                {
                                  type: "table",
                                  columns: ["Quadrant", "Key Evidenced Factors"],
                                  rows: [
                                    { cells: ["Strengths", "350M monthly users across 250,000 wikis"], claimRefs: ["c1"] },
                                    { cells: ["Weaknesses", "Heavy display ad density & editor friction"], claimRefs: ["c1"] },
                                    { cells: ["Opportunities", "Entertainment partnerships & audience monetization"], claimRefs: ["c1"] },
                                    { cells: ["Threats", "Independent wiki forks (wiki.gg) & AI search overviews"], claimRefs: ["c1"] },
                                  ],
                                  claimRefs: ["c1"],
                                },
                              ],
                            },
                            { heading: "Strategic Implications", blocks: [{ type: "paragraph", text: "Balancing display ad monetization against volunteer editor retention is critical.", claimRefs: ["c1"] }] },
                            { heading: "Conclusion", blocks: [{ type: "paragraph", text: "Fandom retains strong reach while facing competitive wiki migration pressures.", claimRefs: ["c1"] }] },
                          ],
                          claims: [
                            { ref: "c1", text: "Fandom operates an ad-funded wiki network with 350 million monthly users across 250,000 wikis while facing ad-density criticisms, wiki.gg forks, and AI search overview threats.", evidenceIds: ["e1"], kind: "fact", conflict: false },
                          ],
                          missingInformation: [],
                          conflicts: [],
                        }),
                      },
                      finish_reason: "stop",
                    },
                  ],
                  usage: { prompt_tokens: 410, completion_tokens: 320, total_tokens: 730 },
                }),
                { status: 200, headers: { "content-type": "application/json" } },
              );
            },
          },
        ),
    );
    assert.equal(out.status, "completed", `Expected completed report via Groq fallback, got status=${out.status}`);
    assert.equal(out.report?.analysisStatus, "complete");
    assert.equal(called.length, 2, `Must complete within Quick 2/2 AI budget, got ${called.length} calls: ${JSON.stringify(called)}`);
    assert.ok(called[0].includes("gemini-3.8-flash"), "Attempt 1 should probe Gemini 3.8 Flash");
    assert.ok(called[1].includes("api.groq.com"), "Attempt 2 must pivot to Groq rather than spending final attempt on sibling Gemini 3.5");
    assert.equal(called.filter((u) => u.includes("openrouter")).length, 0, "Must not touch OpenRouter when Groq succeeds");
    assert.equal(out.report?.generationTelemetry?.primaryProvider, "groq");
    assert.equal(out.report?.generationTelemetry?.primaryRequestedModel, "openai/gpt-oss-120b");
    return `Gemini 3.8 503 probe -> pivoted cleanly to Groq (openai/gpt-oss-120b) within 2/2 Quick AI budget`;
  });

  await test("V3.3.0.1 Fix 2: Strategic Implications & ad-funded monetization questions never emit SaaS pricing tiers", async () => {
    const plan = buildPlan({ url: "https://fandom.com/", mode: "swot", depth: "quick" });
    const stratObj = plan.objectives?.find((o) => /Strategic Implications/i.test(o.text));
    assert.ok(stratObj, "SWOT plan must include Strategic Implications objective");
    const allQuestions = (plan.objectives ?? []).flatMap((o) => o.questions).join(" ");
    assert.ok(!/free and paid plans|billing cadence|enterprise terms|differentiate .* tiers/i.test(allQuestions), `Ad-funded SWOT questions must not ask for SaaS pricing tiers: ${allQuestions}`);
    assert.ok(stratObj!.questions.some((q) => /strengths|weaknesses|trade-offs|priorities/i.test(q)), `Expected strategic cross-quadrant questions, got: ${JSON.stringify(stratObj!.questions)}`);

    const adMonetizationQs = questionsForObjective("Monetization & Community Model: Advertising revenue and sponsorships", "Fandom", "ad_funded_platform");
    assert.ok(adMonetizationQs.some((q) => /advertising|sponsorships|ad load/i.test(q)));
    assert.ok(!adMonetizationQs.some((q) => /billing cadence|free and paid plans/i.test(q)));

    const saasPricingQs = questionsForObjective("Pricing & Plans: Commercial tiers and enterprise billing", "Stripe", "saas_company");
    assert.ok(saasPricingQs.some((q) => /free and paid plans|billing cadence/i.test(q)), "SaaS entities must retain pricing tier questions");
    return `Strategic Implications & ad_funded_platform questions verified free of SaaS pricing mismatch; SaaS pricing questions preserved`;
  });

  await test("V3.3.0.1 Fix 3: Forum threads on community.* classified as COMMUNITY_CONTENT and thin SEO essay farms penalized/capped", async () => {
    const fandomEntity = resolveEntityInfo("https://fandom.com/");
    const forumCls = classifySourceOwnership("https://community.fandom.com/f/p/4400000000003821550", [fandomEntity], {
      title: "Why are ads so intrusive on Fandom?",
    });
    assert.equal(forumCls.ownership, "COMMUNITY_CONTENT", "community.fandom.com/f/p/... must be COMMUNITY_CONTENT, not TARGET_OFFICIAL");
    assert.equal(forumCls.type, "community_discussion");

    const staffBlogCls = classifySourceOwnership("https://community.fandom.com/wiki/Community_Central:Staff_Blog", [fandomEntity], {
      title: "Fandom Staff Blog",
    });
    assert.equal(staffBlogCls.ownership, "TARGET_OFFICIAL", "Official staff blog must remain TARGET_OFFICIAL");

    const seoFarms = [
      "https://canvasbusinessmodel.com/blogs/swot-analysis/fandom-swot-analysis",
      "https://www.fernfortuniversity.com/term-papers/swot/1433/fandom.php",
      "https://oboe.com/fandom-swot",
      "https://polaris7.io/fandom-swot-analysis",
    ];
    for (const u of seoFarms) {
      const auth = assessSourceAuthority({ url: u, title: "Fandom SWOT Analysis", ownership: "THIRD_PARTY_ANALYSIS", targetEntities: [fandomEntity] });
      assert.equal(auth.tier, "low", `${u} must be classified as low-authority thin SEO aggregator`);
    }

    const reputableScore = scoreSearchResultRelevance(
      { title: "Fandom wiki migration and ad criticisms", url: "https://www.theverge.com/2024/fandom-wikis", domain: "theverge.com", snippet: "Fandom faces community migrations to wiki.gg over heavy advertising." },
      ["fandom.com"],
      fandomEntity.terms,
      [fandomEntity],
    );
    const seoFarmScore = scoreSearchResultRelevance(
      { title: "Fandom SWOT Analysis", url: seoFarms[0], domain: "canvasbusinessmodel.com", snippet: "Fandom SWOT analysis strengths weaknesses opportunities threats." },
      ["fandom.com"],
      fandomEntity.terms,
      [fandomEntity],
    );
    assert.ok(reputableScore > seoFarmScore + 4, `Reputable reporting (${reputableScore}) must strongly outrank thin SEO SWOT farm (${seoFarmScore})`);

    // Filter cap: when >= 3 stronger sources exist, thin SEO snippet farms are capped at <= 2
    const plan = buildPlan({ url: "https://fandom.com/", mode: "swot", depth: "quick" });
    const mixedSources: ResearchSource[] = [
      mkResearchSource(
        "s_off",
        "https://about.fandom.com/about",
        "About Fandom",
        "Fandom operates an ad-funded entertainment and gaming wiki network serving more than 350 million monthly unique visitors across over 250,000 community-edited wikis worldwide, partnering with major studios and advertisers.",
        [fandomEntity],
        { origin: "user_provided" },
      ),
      mkResearchSource(
        "s_verge",
        "https://www.theverge.com/fandom",
        "The Verge on Fandom",
        "Fandom faces ongoing criticisms from volunteer wiki editors and readers over intrusive display advertising, prompting several major gaming communities to fork and migrate to independent hosts such as wiki.gg.",
        [fandomEntity],
        { origin: "web_search" },
      ),
      mkResearchSource(
        "s_wiki",
        "https://en.wikipedia.org/wiki/Fandom_(website)",
        "Fandom - Wikipedia",
        "Fandom (formerly known as Wikia) was founded in 2004 by Jimmy Wales and Angela Beesley Starling and operates an ad-supported wiki hosting service covering movies, television, comics, and video games.",
        [fandomEntity],
        { origin: "web_search" },
      ),
      ...seoFarms.map((u, idx) =>
        mkResearchSource(`s_seo_${idx}`, u, `Fandom SWOT Analysis #${idx + 1}`, "Fandom strengths weaknesses opportunities threats advertising reach competition and community wiki scale.", [fandomEntity], {
          origin: "web_search",
          completeness: "search_snippet_only",
        }),
      ),
    ];
    const filtered = filterRelevantSources(mixedSources, [fandomEntity], plan);
    const keptLowSnippets = filtered.relevant.filter((s) => s.authorityTier === "low" && s.completeness === "search_snippet_only").length;
    assert.ok(keptLowSnippets <= 2, `Thin SEO snippet farms must be capped at <= 2 when strong sources exist, got ${keptLowSnippets}`);
    return `Forum threads tagged COMMUNITY_CONTENT; thin SEO SWOT farms penalized (${seoFarmScore} vs ${reputableScore}) & capped to ${keptLowSnippets}/4`;
  });

  await test("V3.3.0.1 Fix 4: Account-drawer UI boilerplate stripped & evidence_only reports set coverageStatus='limited'", async () => {
    const html = `<html><head><title>Fandom</title></head><body><main>
      <p>New to Fandom? Unlock more settings:</p>
      <p>Create your free account or log in to save your choices across sessions.</p>
      <p>Disable on-wiki scripts and stylesheets.</p>
      <p>Fandom is the world's largest fan platform, connecting over 350 million monthly visitors across 250,000 entertainment and gaming communities.</p>
    </main></body></html>`;
    const extracted = extractHtml(html, "https://fandom.com/");
    assert.ok(!/New to Fandom\?|Create your free account or log in|Disable on-wiki scripts/i.test(extracted.text), `Account boilerplate leaked into extracted text: ${extracted.text}`);
    assert.ok(extracted.text.includes("350 million monthly visitors"), "Substantive content must be preserved");

    const evOnly = await withMockEnv({ GEMINI_API_KEY: "", GROQ_API_KEY: "gsk_mock", OPENROUTER_API_KEY: "" }, () =>
      runResearch(
        { url: "https://fandom.com/", mode: "swot", depth: "quick", reportLength: "concise", external: false, pdf: false },
        () => {},
        undefined,
        {
          availabilityProbe: "skip",
          fetchPage: async (u) =>
            mkPage(
              u,
              "Fandom",
              "Fandom operates more than 250,000 community-edited entertainment and gaming wikis reaching over 350 million monthly visitors worldwide, supported primarily by digital advertising and studio sponsorships.",
            ),
          discover: async () => ({ candidates: [], robotsChecked: true, sitemapsChecked: 0, warnings: [] }),
          fetchImpl: async () => new Response(JSON.stringify({ error: { message: "rate limited" } }), { status: 429 }),
        },
      ),
    );
    assert.equal(evOnly.status, "partial");
    assert.equal(evOnly.report?.analysisStatus, "evidence_only");
    assert.equal(evOnly.report?.coverageStatus, "limited", "evidence_only partial report must report coverageStatus='limited', never 'complete'");
    return `UI account-drawer chrome stripped cleanly; evidence_only report coverageStatus='limited' verified`;
  });

  console.log(`\n=== AUDIT SUITE SUMMARY: ${passedTests} passed, ${failedTests} failed (0 live API calls) ===`);
  if (failedTests > 0) process.exit(1);
}

main().catch((err) => {
  console.error("UNCAUGHT AUDIT ERROR:", err);
  process.exit(1);
});
