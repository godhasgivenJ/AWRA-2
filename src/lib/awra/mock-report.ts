import { hostOf, modeDef } from "./modes";
import type { Plan, Report, RequestInput } from "./schema";

// Development sample (Phase 1/4 mock mode). Fictional "Acme"; no external requests.
const T = "2026-12-03T10:00:00.000Z";
const src = (n: number, id: string, title: string, domain: string, type: string, sc: Report["sources"][number]["statementClass"], comp: Report["sources"][number]["completeness"], ex: string[], pub?: string): Report["sources"][number] =>
  ({ id, n, cited: true, title, url: `https://${domain}/${id}`, canonicalUrl: `https://${domain}/${id}`, domain, type, statementClass: sc, origin: "site_discovery", publishedDate: pub, accessDate: T, completeness: comp, extractionMethod: comp === "search_snippet_only" ? "search_snippet" : "fetch_cheerio", excerpts: ex });
const cl = (n: number, text: string, sourceIds: string[], excerpts: string[], status: Report["claims"][number]["status"], limitations: string[] = [], kind: "fact" | "inference" = "fact"): Report["claims"][number] =>
  ({ id: `clm_${n}`, text, sourceIds, excerpts: excerpts.map((t, i) => ({ sourceId: sourceIds[i] ?? sourceIds[0], text: t })), status, kind, limitations });

export const MOCK_REPORT: Report = {
  id: "rpt_mock000001", title: "Acme Platform: Product and Pricing Analysis (sample)", researchDate: T, websites: ["acme.example"], mode: "product_pricing", modeLabel: "Product & Pricing Analysis", depth: "standard", citationStyle: "full", status: "complete",
  executiveSummary: { text: "Acme is a usage-based developer platform with a free tier and per-seat team plans. Sources disagree on the Pro price.", claimIds: ["clm_1", "clm_2"], cites: [1, 2] },
  keyFindings: [
    { id: "kf_1", text: "Pro plan is listed at $29/month on the homepage and $39/month on the pricing page.", claimIds: ["clm_2", "clm_3"], cites: [1, 2] },
    { id: "kf_2", text: "Requests are limited to 100 per second per project, with a burst of 300.", claimIds: ["clm_4"], cites: [3] },
  ],
  sections: [
    { id: "sec_1_overview", heading: "Product overview", blocks: [
      { type: "paragraph", text: "Acme is a usage-based developer platform founded in 2019, serving small teams.", claimIds: ["clm_1"], cites: [1] },
      { type: "bullets", items: [{ text: "Free plan includes 3 projects", claimIds: ["clm_5"], cites: [2] }, { text: "Team plans are billed per seat", claimIds: ["clm_2"], cites: [1] }] },
      { type: "paragraph", text: "The pricing model suggests a bottom-up adoption strategy.", claimIds: ["clm_6"], cites: [1, 2] },
    ] },
    { id: "sec_2_pricing", heading: "Pricing and plans", blocks: [
      { type: "table", caption: "Plan comparison (as published)", columns: ["Plan", "Price", "Billing"], rows: [["Free", "$0", "n/a"], ["Pro", "$29 or $39", "per seat / month"], ["Enterprise", "Not available", "Not available"]],
        cellClaims: [[[], ["clm_5"], []], [[], ["clm_2", "clm_3"], ["clm_2"]], [[], [], []]], claimIds: ["clm_2", "clm_3", "clm_5"], cites: [1, 2] },
      { type: "chart", title: "Pro price by source", unit: "USD / seat / month", kind: "bar", data: [{ label: "Homepage", value: 29, claimIds: ["clm_2"], cites: [1] }, { label: "Pricing page", value: 39, claimIds: ["clm_3"], cites: [2] }] },
      { type: "callout", tone: "warning", text: "The two prices may reflect different dates or billing terms; neither was selected.", claimIds: ["clm_2", "clm_3"], cites: [1, 2] },
    ] },
    { id: "sec_3_limits", heading: "Limits and performance", blocks: [{ type: "paragraph", text: "Each project is capped at 100 requests per second, with a burst allowance of 300.", claimIds: ["clm_4"], cites: [3] }] },
  ],
  claims: [
    cl(1, "Acme is a usage-based developer platform founded in 2019.", ["src_home"], ["Acme is a usage-based developer platform founded in 2019."], "SOURCE_REPORTED", ["Stated by the organisation itself; not independently confirmed."]),
    cl(2, "The Pro plan costs $29/month per seat.", ["src_home"], ["The Pro plan costs $29/month per seat for teams."], "CONFLICTING", ["Sources disagree; see conflicting information."]),
    cl(3, "The Pro plan costs $39/month per seat.", ["src_pricing"], ["The Pro plan costs $39/month per seat and includes unlimited projects."], "CONFLICTING", ["Sources disagree; see conflicting information."]),
    cl(4, "Rate limit is 100 requests/second with 300 burst.", ["src_docs"], ["Rate limits are 100 requests per second per project with a burst of 300 requests."], "SOURCE_REPORTED", ["Stated by the organisation itself; not independently confirmed."]),
    cl(5, "The Free plan includes 3 projects.", ["src_pricing", "src_review"], ["The Free plan includes 3 projects for individuals.", "Reviewers note the free plan allows 3 projects."], "CORROBORATED"),
    cl(6, "Pricing suggests a bottom-up adoption strategy.", ["src_home", "src_pricing"], ["The Pro plan costs $29/month per seat for teams.", "The Free plan includes 3 projects for individuals."], "INFERENCE", ["Analytical interpretation derived from the cited evidence, not a stated fact."], "inference"),
  ],
  citations: [{ n: 1, sourceId: "src_home" }, { n: 2, sourceId: "src_pricing" }, { n: 3, sourceId: "src_docs" }, { n: 4, sourceId: "src_review" }],
  sources: [
    src(1, "src_home", "Acme — Home", "acme.example", "official_website", "official", "full_page", ["Acme is a usage-based developer platform founded in 2019.", "The Pro plan costs $29/month per seat for teams."]),
    src(2, "src_pricing", "Acme — Pricing", "acme.example", "official_website", "official", "full_page", ["The Pro plan costs $39/month per seat and includes unlimited projects.", "The Free plan includes 3 projects for individuals."]),
    src(3, "src_docs", "Acme Docs — Rate limits", "docs.acme.example", "official_documentation", "official", "full_page", ["Rate limits are 100 requests per second per project with a burst of 300 requests."]),
    src(4, "src_review", "Acme review (snippet)", "reviews.example.org", "independent_review", "search_snippet", "search_snippet_only", ["Reviewers note the free plan allows 3 projects."], "2026-05-01"),
  ],
  conflicts: [{ id: "x1", kind: "pricing", topic: "Price of the pro plan (month)", note: "Sources report different values. They may reflect different dates, regions, billing terms or rounds; none was selected over the others.",
    values: [{ value: "$29", sourceId: "src_home", accessDate: T, excerpt: "The Pro plan costs $29/month per seat for teams." }, { value: "$39", sourceId: "src_pricing", accessDate: T, excerpt: "The Pro plan costs $39/month per seat and includes unlimited projects." }] }],
  missingInformation: ["Enterprise pricing", "Funding and investors"],
  limitations: ["1 source is a search-result snippet and was not read in full.", "Sample data for development: not real research.", "Official statements are the organisation's own claims. Evidence statuses are rule-based and are not confidence scores."],
  methodology: ["Mock report; no pages were fetched and no AI provider was called."],
  usage: { limits: { page: 8, search: 3, ai: 3 }, used: { page: 0, search: 0, ai: 0 }, pagesRetrieved: 0, estInputTokens: 0, reportedTokens: 0, aiAttempts: [] },
  warnings: [],
};

let mockSeq = 0;

/** Builds a clearly labelled mock sample report reflecting the user's configuration (0 API calls). */
export function buildMockReport(base: RequestInput, plan: Plan): Report {
  const sites = plan.sites.length ? plan.sites : [base.url || "acme.example"];
  const domains = sites.map(hostOf);
  const def = modeDef(base.mode);
  const depth = base.depth ?? "standard";
  const citationStyle = base.citation ?? "key";
  const id = `rpt_mock_${Date.now().toString(36)}${(mockSeq++).toString(36)}`;
  const primary = domains[0] || "acme.example";
  return {
    ...MOCK_REPORT,
    id,
    title: `${plan.objective || `${def.label}: ${primary}`} (mock sample)`.slice(0, 200),
    researchDate: new Date().toISOString(),
    websites: domains,
    mode: base.mode,
    modeLabel: def.label,
    depth,
    reportLength: base.reportLength ?? "standard",
    customLength: base.customLength || undefined,
    question: base.question || undefined,
    plan,
    citationStyle,
    usage: {
      ...MOCK_REPORT.usage,
      limits: { page: plan.budget.pages, search: plan.budget.searches, ai: plan.budget.aiAttempts },
    },
  };
}
