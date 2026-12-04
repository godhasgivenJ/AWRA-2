// Offline validation for AWRA V2.5 (100% mocked, zero live external API calls).
import assert from "node:assert/strict";
import { buildPlan, detectProfileSuggestion, resolveEntityInfo } from "../src/lib/awra/modes.ts";
import { MOCK_REPORT } from "../src/lib/awra/mock-report.ts";
import { ReportSchema, type ProgressEvent } from "../src/lib/awra/schema.ts";
import { generate } from "../src/lib/awra/server/ai.ts";
import { Budget } from "../src/lib/awra/server/budget.ts";
import { caches, providerHealth } from "../src/lib/awra/server/cache.ts";
import { providerStatuses } from "../src/lib/awra/server/env.ts";
import { filterRelevantSources } from "../src/lib/awra/server/evidence.ts";
import type { ExtractedPage } from "../src/lib/awra/server/extract.ts";
import { retryReportAnalysis, runResearch } from "../src/lib/awra/server/orchestrator.ts";
import { filterRelevantSearchResults, type SearchResult } from "../src/lib/awra/server/search.ts";
import { clearResearchDraft, loadResearchDraft, saveResearchDraft } from "../src/lib/awra/draft.ts";

function makePage(url: string, title: string, text: string, extra: Partial<ExtractedPage> = {}): ExtractedPage {
  return {
    url,
    canonicalUrl: url,
    title,
    meta: {},
    text,
    headings: [{ level: 1, text: title }],
    paragraphs: [text],
    lists: [],
    tables: [],
    internalLinks: [],
    externalLinks: [],
    documentLinks: [],
    pricing: [],
    techHints: [],
    method: "fetch_cheerio",
    fetchedAt: new Date().toISOString(),
    truncated: false,
    ...extra,
  };
}

const VALID_AI_JSON = JSON.stringify({
  title: "Evidence-Grounded Research Report",
  executiveSummary: { text: "Grounded synthesis from collected relevant sources.", claimRefs: ["c1"] },
  keyFindings: [{ text: "Primary finding backed by collected evidence.", claimRefs: ["c1"] }],
  sections: [
    {
      heading: "Overview and Key Evidence",
      blocks: [{ type: "paragraph", text: "Detailed evidence-backed analysis of the target subject.", claimRefs: ["c1"] }],
    },
    {
      heading: "Projects and Technical Focus",
      blocks: [{ type: "paragraph", text: "Secondary evidence-backed analysis.", claimRefs: ["c1"] }],
    },
  ],
  claims: [{ ref: "c1", text: "Target entity has verifiable public documentation.", evidenceIds: ["e1"], kind: "fact", conflict: false }],
  missingInformation: [],
  conflicts: [],
});

async function main() {
  // ---- 1. Provider health isolation & unsupported model skipped before execution ----
  process.env.GEMINI_API_KEY = "mock-gemini-key";
  process.env.GROQ_API_KEY = "mock-groq-key";
  process.env.OPENROUTER_API_KEY = "mock-or-key";
  process.env.TAVILY_API_KEY = "mock-tavily-key";
  process.env.FREE_TIER_ONLY = "true";
  caches.availability.clear();
  providerHealth.clear();

  // Simulate provider-wide Gemini timeout (90003ms) recorded on gemini:* — MUST NOT leak onto gemini-3.8-flash-lite or healthy latency!
  providerHealth.recordFailure({
    key: "gemini:*",
    provider: "gemini",
    category: "TIMEOUT",
    cooldownMs: 300_000,
    latencyMs: 90_003,
  });

  const statuses1 = providerStatuses();
  const flashLiteNext = statuses1.find((p) => p.id === "gemini_flash_lite_next")!;
  assert.equal(flashLiteNext.eligible, false, "gemini-3.8-flash-lite must be marked ineligible");
  assert.equal(flashLiteNext.statusLabel, "Unavailable for text generation");
  assert.equal(flashLiteNext.latencyMs, undefined, "unsupported model must NEVER inherit 90003ms latency");

  const gemPrimary = statuses1.find((p) => p.id === "gemini")!;
  assert.equal(gemPrimary.statusLabel, "Cooling down");
  assert.equal(gemPrimary.latencyMs, undefined, "timeout failure must NOT display as healthy latencyMs");
  assert.equal(gemPrimary.lastFailureLatencyMs, 90_003, "failure duration tracked separately");

  // ---- 2. Gemini provider-wide overload redirects straight to Groq without wasting attempts on other Gemini models ----
  caches.availability.clear();
  providerHealth.clear();
  const calledUrls: string[] = [];
  const overloadFetch: typeof fetch = async (input) => {
    const u = String(input);
    calledUrls.push(u);
    if (u.includes("generativelanguage.googleapis.com")) {
      return new Response(
        JSON.stringify({ error: { code: 503, status: "UNAVAILABLE", message: "Service unavailable due to backend overload" } }),
        { status: 503, headers: { "content-type": "application/json" } },
      );
    }
    return new Response(
      JSON.stringify({
        choices: [{ message: { content: VALID_AI_JSON }, finish_reason: "stop" }],
        usage: { prompt_tokens: 100, completion_tokens: 80, total_tokens: 180 },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };
  const bAi = new Budget("standard");
  const aiRes = await generate({ user: "Test", json: true }, bAi, { fetchImpl: overloadFetch });
  assert.equal(aiRes.provider, "groq", "provider-wide Gemini 503 must skip remaining Gemini models and route to Groq");
  assert.equal(calledUrls.filter((u) => u.includes("generativelanguage")).length, 1, "must NOT try gemini-3.8-flash-lite or gemini-3.5-flash-lite after provider-wide Gemini outage");
  assert.ok(!calledUrls.some((u) => u.includes("gemini-3.8-flash-lite")), "unsupported model must never be requested");

  const statuses2 = providerStatuses();
  const groqSt = statuses2.find((p) => p.id === "groq")!;
  assert.equal(groqSt.statusLabel, "Available");
  assert.equal(typeof groqSt.latencyMs, "number");
  const gem35St = statuses2.find((p) => p.id === "gemini_fallback")!;
  assert.equal(gem35St.latencyMs, undefined, "sibling Gemini model must not inherit unrelated latency");

  // ---- 3. Entity-aware target identification (GitHub profile, LinkedIn profile, GitHub repo, product listing) ----
  const ghProfile = resolveEntityInfo("https://github.com/godhasgivenJ");
  assert.equal(ghProfile.kind, "person_or_org_profile");
  assert.equal(ghProfile.isPlatformHosted, true);
  assert.equal(ghProfile.hostPlatform, "GitHub");
  assert.equal(ghProfile.handle, "godhasgivenJ");
  assert.equal(ghProfile.scopedPathPrefix, "/godhasgivenJ");
  assert.ok(ghProfile.excludedPlatformTerms.includes("github"));

  const liProfile = resolveEntityInfo("https://www.linkedin.com/in/jonathan-rony/");
  assert.equal(liProfile.kind, "person_profile");
  assert.equal(liProfile.name, "Jonathan Rony");
  assert.equal(liProfile.hostPlatform, "LinkedIn");
  assert.ok(liProfile.excludedPlatformTerms.includes("linkedin"));

  const ghRepo = resolveEntityInfo("https://github.com/vercel/next.js");
  assert.equal(ghRepo.kind, "repository");
  assert.equal(ghRepo.name, "vercel/next.js");
  assert.equal(ghRepo.scopedPathPrefix, "/vercel/next.js");

  const suggestion = detectProfileSuggestion(
    ["https://github.com/godhasgivenJ", "https://www.linkedin.com/in/jonathan-rony/"],
    "business_model",
  );
  assert.equal(suggestion?.id, "personal_profile", "must suggest Personal / Professional Profile for personal URLs");

  // Business Model on personal profiles must NEVER generate GitHub business model queries!
  const bmPlan = buildPlan({
    url: "https://github.com/godhasgivenJ",
    extraUrls: ["https://www.linkedin.com/in/jonathan-rony/"],
    mode: "business_model",
    depth: "deep",
    urlRelationship: "combined",
  });
  assert.ok(
    bmPlan.searchQueries.every((q) => !/github.*(pricing|valuation|revenue|business model)/i.test(q)),
    `must not query GitHub business model: ${JSON.stringify(bmPlan.searchQueries)}`,
  );

  // ---- 4. Source relevance filtering rejects GitHub pricing/valuation/revenue noise ----
  const noisyResults: SearchResult[] = [
    {
      title: "GitHub Pricing · Plans for every developer",
      url: "https://github.com/pricing",
      domain: "github.com",
      snippet: "GitHub Free, Team ($4/user/month), and Enterprise ($21/user/month) pricing.",
      accessDate: new Date().toISOString(),
      provider: "tavily",
      contentKind: "search_snippet",
      fullPageRead: false,
    },
    {
      title: "GitHub Valuation, Annual Revenue and Business Model 2026",
      url: "https://businessinsights.example/github-revenue",
      domain: "businessinsights.example",
      snippet: "Microsoft acquired GitHub for $7.5B; GitHub annual revenue surpassed $2B.",
      accessDate: new Date().toISOString(),
      provider: "tavily",
      contentKind: "search_snippet",
      fullPageRead: false,
    },
    {
      title: "godhasgivenJ (Jonathan Rony) · GitHub",
      url: "https://github.com/godhasgivenJ",
      domain: "github.com",
      snippet: "Jonathan Rony (godhasgivenJ) builds AI web research tools and TypeScript applications.",
      accessDate: new Date().toISOString(),
      provider: "tavily",
      contentKind: "search_snippet",
      fullPageRead: false,
    },
    {
      title: "Jonathan Rony — Software Engineer Portfolio",
      url: "https://jonathanrony.dev/projects",
      domain: "jonathanrony.dev",
      snippet: "Public portfolio of Jonathan Rony featuring AWRA and open-source web engineering projects.",
      accessDate: new Date().toISOString(),
      provider: "tavily",
      contentKind: "search_snippet",
      fullPageRead: false,
    },
  ];
  const filtered = filterRelevantSearchResults(noisyResults, "https://github.com/godhasgivenJ", [], [], [ghProfile, liProfile]);
  assert.equal(filtered.rejectedCount, 2, "must reject GitHub pricing and GitHub valuation/revenue articles");
  assert.equal(filtered.accepted.length, 2, "must keep only actual subject results");
  assert.ok(filtered.accepted.every((r) => !r.url.includes("github.com/pricing") && !r.url.includes("github-revenue")));

  // ---- 5. Website extraction timeout recovery + alternative public sources (aan.com scenario) ----
  caches.extraction.clear();
  caches.search.clear();
  caches.availability.clear();
  providerHealth.clear();
  const eventsAan: ProgressEvent[] = [];
  const aanSearchFetch: typeof fetch = async (input) => {
    const u = String(input);
    if (u.includes("api.tavily.com")) {
      return new Response(
        JSON.stringify({
          results: [
            {
              title: "American Academy of Neurology (AAN) — Official Overview",
              url: "https://en.wikipedia.org/wiki/American_Academy_of_Neurology",
              content: "The American Academy of Neurology (aan.com) is an international professional association of over 40,000 neurologists founded in 1948.",
              score: 0.92,
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response(
      JSON.stringify({
        candidates: [{ content: { parts: [{ text: VALID_AI_JSON }] }, finishReason: "STOP" }],
        usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 90, totalTokenCount: 210 },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };
  const aanOutcome = await runResearch(
    { url: "https://www.aan.com/", mode: "company_profile", depth: "quick", external: true, pdf: false },
    (e) => eventsAan.push(e),
    undefined,
    {
      fetchImpl: aanSearchFetch,
      fetchPage: async (u) => {
        if (u.includes("aan.com")) {
          const { AwraError } = await import("../src/lib/awra/server/errors.ts");
          throw new AwraError("TIMEOUT", "Request timed out");
        }
        return makePage(u, "AAN Wikipedia", "The American Academy of Neurology (aan.com) is a professional medical society of over 40,000 neurologists founded in 1948.");
      },
    },
  );
  assert.equal(aanOutcome.status, "completed", "primary site timeout must fall back to alternative public sources instead of failing");
  assert.ok((aanOutcome.report?.sources.length ?? 0) >= 1, "must preserve alternative public sources");
  assert.ok(aanOutcome.report?.limitations.some((l) => /aan\.com.*TIMEOUT/i.test(l)), "must disclose extraction timeout limitation");

  // ---- 6. Multi-URL modes (Combined, Compare, Primary + References) + Per-URL Coverage ----
  for (const rel of ["combined", "compare", "primary_references"] as const) {
    caches.extraction.clear();
    caches.search.clear();
    const out = await runResearch(
      {
        url: "https://github.com/godhasgivenJ",
        extraUrls: ["https://www.linkedin.com/in/jonathan-rony/"],
        urlRelationship: rel,
        mode: rel === "compare" ? "comparison" : "personal_profile",
        depth: "standard",
        external: false,
        pdf: false,
      },
      () => {},
      undefined,
      {
        fetchImpl: aanSearchFetch,
        fetchPage: async (u) =>
          u.includes("github.com")
            ? makePage(u, "godhasgivenJ (Jonathan Rony) · GitHub", "Jonathan Rony builds TypeScript and Next.js applications including AWRA.", { profileName: "Jonathan Rony" })
            : makePage(u, "Jonathan Rony | LinkedIn", "Jonathan Rony is a software engineer specializing in full-stack AI web engineering and TypeScript.", { profileName: "Jonathan Rony" }),
      },
    );
    assert.equal(out.status, "completed", `multi-URL (${rel}) must succeed`);
    assert.equal(out.report?.urlRelationship, rel);
    assert.equal(out.report?.urlCoverage?.length, 2, `per-URL coverage must include both URLs for ${rel}`);
    assert.ok(out.report!.urlCoverage!.every((c) => c.pagesAttempted >= 1 && c.pagesRetrieved >= 1), `both URLs must be independently covered for ${rel}`);
    if (rel === "primary_references") {
      assert.equal(out.report!.urlCoverage![0].role, "primary");
      assert.equal(out.report!.urlCoverage![1].role, "reference");
    } else if (rel === "compare") {
      assert.equal(out.report!.urlCoverage![0].role, "compared");
      assert.equal(out.report!.urlCoverage![1].role, "compared");
    }
  }

  // ---- 7. Evidence preservation after AI failure + targeted Retry AI Analysis (0 page/search calls) ----
  caches.extraction.clear();
  caches.availability.clear();
  providerHealth.clear();
  const failAiFetch: typeof fetch = async () =>
    new Response(JSON.stringify({ error: { code: 503, status: "UNAVAILABLE", message: "Service unavailable" } }), {
      status: 503,
      headers: { "content-type": "application/json" },
    });
  const partialOut = await runResearch(
    { url: "https://gamma.app", mode: "product_pricing", depth: "quick", external: false, pdf: false },
    () => {},
    undefined,
    {
      fetchImpl: failAiFetch,
      fetchPage: async (u) =>
        makePage(u, "Gamma — AI Presentations", "Gamma offers Free ($0), Plus ($8/seat/month billed annually), and Pro ($15/seat/month billed annually) plans for AI presentations."),
    },
  );
  assert.equal(partialOut.status, "partial", "AI failure after collection must return partial report with preserved evidence");
  assert.ok((partialOut.report?.sources.length ?? 0) >= 1);
  assert.ok(partialOut.report?.retryContext?.passages.length);

  caches.availability.clear();
  providerHealth.clear();
  const retryOut = await retryReportAnalysis(
    { report: partialOut.report! },
    () => {},
    undefined,
    { fetchImpl: aanSearchFetch },
  );
  assert.equal(retryOut.status, "completed", "targeted Retry AI Analysis must succeed on preserved evidence");
  assert.equal(retryOut.report?.id, partialOut.report!.id, "report ID must be preserved on retry");
  assert.equal(retryOut.report?.usage.used.page, partialOut.report!.usage.used.page, "retry must make 0 new page fetches");

  // ---- 8. Existing saved report backward compatibility ----
  assert.ok(ReportSchema.parse(MOCK_REPORT), "existing MOCK_REPORT must remain 100% schema-compatible");

  // ---- 9. Draft persistence roundtrip & intentional clear (mocked localStorage) ----
  const mem = new Map<string, string>();
  (globalThis as unknown as { window?: unknown }).window = {
    localStorage: {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => { mem.set(k, v); },
      removeItem: (k: string) => { mem.delete(k); },
    },
  };
  saveResearchDraft({
    url: "https://github.com/godhasgivenJ",
    extraUrls: ["https://www.linkedin.com/in/jonathan-rony/"],
    question: "Summarize public engineering projects",
    mode: "personal_profile",
    urlRelationship: "combined",
    editedTopics: ["Public repositories", "Work experience"],
  });
  const restored = loadResearchDraft();
  assert.equal(restored?.url, "https://github.com/godhasgivenJ");
  assert.equal(restored?.extraUrls[0], "https://www.linkedin.com/in/jonathan-rony/");
  assert.equal(restored?.question, "Summarize public engineering projects");
  assert.equal(restored?.editedTopics?.length, 2);
  clearResearchDraft();
  assert.equal(loadResearchDraft(), null, "intentionally cleared draft must NOT restore");
  delete (globalThis as unknown as { window?: unknown }).window;

  // ---- 10. Source filter rejects platform-only pages at source level ----
  const sourceCheck = filterRelevantSources(
    [
      {
        id: "src_off",
        title: "GitHub Enterprise Pricing",
        url: "https://github.com/pricing",
        canonicalUrl: "https://github.com/pricing",
        domain: "github.com",
        type: "official_website",
        origin: "web_search",
        accessDate: new Date().toISOString(),
        text: "GitHub Enterprise costs $21 per user per month.",
        excerpts: [],
        extractionMethod: "search_snippet",
        extractionStatus: "ok",
        completeness: "search_snippet_only",
        contentHash: "h1",
      },
      {
        id: "src_ok",
        title: "godhasgivenJ Profile",
        url: "https://github.com/godhasgivenJ",
        canonicalUrl: "https://github.com/godhasgivenJ",
        domain: "github.com",
        type: "official_website",
        origin: "user_provided",
        accessDate: new Date().toISOString(),
        text: "Jonathan Rony public repositories and TypeScript work.",
        excerpts: [],
        extractionMethod: "fetch_cheerio",
        extractionStatus: "ok",
        completeness: "full_page",
        contentHash: "h2",
      },
    ],
    [ghProfile, liProfile],
  );
  assert.equal(sourceCheck.relevant.length, 1);
  assert.equal(sourceCheck.rejected.length, 1);

  console.log("V2.5 VALIDATION PASSED (10/10 offline checks, 0 live API calls)");
}

main().catch((err) => {
  console.error("V2.5 VALIDATION FAILED:", err);
  process.exit(1);
});
