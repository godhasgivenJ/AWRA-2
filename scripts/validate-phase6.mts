// Final Phase 6 critical-path audit: public abuse safeguards, timeout partial results, preference wiring, safe status API. Zero live external API calls.
import assert from "node:assert/strict";
import { buildPlan } from "../src/lib/awra/modes.ts";
import { checkApiAccess, resetRateLimitsForTest } from "../src/lib/awra/server/guard.ts";
import { env, preferredAiProvider } from "../src/lib/awra/server/env.ts";
import { runResearch } from "../src/lib/awra/server/orchestrator.ts";
import { extractHtml } from "../src/lib/awra/server/extract.ts";
import { GET as getProviders } from "../src/app/api/awra/providers/route.ts";

const req = (headers: Record<string, string> = {}) =>
  new Request("http://example.test/api/awra/research", { method: "POST", headers: { host: "example.test", ...headers } });

// 1. Live-research public deployment safeguard (production/VERCEL defaults to disabled)
const origNodeEnv = process.env.NODE_ENV;
const origVercel = process.env.VERCEL;
delete process.env.ENABLE_LIVE_RESEARCH;
process.env.VERCEL = "1";
assert.equal(env.liveResearchEnabled(), false, "Vercel deployment must default to demo mode");
let denied = checkApiAccess(req(), "research");
assert.equal(denied?.status, 503);
delete process.env.VERCEL;
process.env.ENABLE_LIVE_RESEARCH = "true";

// 2. Malformed & cross-origin rejection
assert.equal(checkApiAccess(req({ origin: "not-a-url" }), "research")?.status, 403);
assert.equal(checkApiAccess(req({ origin: "https://evil.example" }), "research")?.status, 403);

// 3. Optional access token gate
process.env.AWRA_ACCESS_TOKEN = "secret-token-123";
assert.equal(checkApiAccess(req(), "research")?.status, 401);
assert.equal(checkApiAccess(req({ "x-awra-token": "wrong" }), "research")?.status, 401);
resetRateLimitsForTest();
assert.equal(checkApiAccess(req({ "x-awra-token": "secret-token-123" }), "research"), null);
delete process.env.AWRA_ACCESS_TOKEN;

// 4. Per-client sliding window & global cap enforcement
resetRateLimitsForTest();
process.env.RATE_LIMIT_RESEARCH_PER_HOUR = "2";
process.env.RATE_LIMIT_GLOBAL_PER_HOUR = "3";
assert.equal(checkApiAccess(req({ "x-forwarded-for": "1.1.1.1" }), "research"), null);
assert.equal(checkApiAccess(req({ "x-forwarded-for": "1.1.1.1" }), "research"), null);
assert.equal(checkApiAccess(req({ "x-forwarded-for": "1.1.1.1" }), "research")?.status, 429, "Per-client cap");
assert.equal(checkApiAccess(req({ "x-forwarded-for": "2.2.2.2" }), "research"), null);
assert.equal(checkApiAccess(req({ "x-forwarded-for": "3.3.3.3" }), "research")?.status, 429, "Global hourly cap");
delete process.env.RATE_LIMIT_RESEARCH_PER_HOUR;
delete process.env.RATE_LIMIT_GLOBAL_PER_HOUR;
resetRateLimitsForTest();

// 5. Language, tone, audience preference propagation into research plan
const plan = buildPlan({ url: "acme.example", mode: "company_profile", language: "Spanish", tone: "Executive", answers: { audience: "Investors" } });
assert.ok(plan.notes.includes("Language: Spanish") && plan.notes.includes("Writing tone: Executive") && plan.notes.includes("Audience: Investors"));

// 6. Bounded execution timeout returns partial report with collected evidence
process.env.GROQ_API_KEY = "mock-key-never-leaked";
const page = (path: string) => extractHtml(`<html><head><title>Acme ${path}</title></head><body><main><p>Acme founded in 2019 offers usage-based plans starting at $29/month.</p></main></body></html>`, "https://acme.example" + path);
let count = 0;
const outcome = await runResearch(
  { url: "acme.example", mode: "website_summary", depth: "quick", external: false },
  () => {},
  undefined,
  {
    maxDurationMs: 60,
    fetchPage: async (u) => {
      if (++count > 1) await new Promise((r) => setTimeout(r, 120));
      return page(new URL(u).pathname);
    },
    discover: async () => ({ candidates: [{ url: "https://acme.example/about", score: 5, categories: [], source: "homepage" }], robotsChecked: true, sitemapsChecked: 0, warnings: [] }),
  },
);
assert.equal(outcome.status, "partial");
assert.ok(outcome.report?.partialReason?.includes("time limit"));
assert.ok((outcome.report?.sources.length ?? 0) >= 1);

// 7. Providers endpoint exposes preferred AI provider, models, budgets, never API keys
const provRes = await getProviders().json();
assert.equal(provRes.preferredAiProvider?.id, "groq");
assert.equal(preferredAiProvider()?.id, "groq");
assert.ok(provRes.budgets?.quick?.pages === 3);
assert.ok(!JSON.stringify(provRes).includes("mock-key-never-leaked"));

if (origNodeEnv !== undefined) (process.env as Record<string, string | undefined>).NODE_ENV = origNodeEnv;
if (origVercel !== undefined) process.env.VERCEL = origVercel;
delete process.env.ENABLE_LIVE_RESEARCH;
console.log("phase6 validation OK");
