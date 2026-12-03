// Deterministic mode templates, questionnaire and plan builder. Client-safe, zero network.
import { MODE_IDS, type ModeId, type Plan, type RequestInput } from "./schema";

type Disc = "product" | "company" | "competitor" | "general";
export type ModeDef = { id: ModeId; label: string; objectives: string[]; disc: Disc; categories: string[]; queries: string[]; sections: string[]; disclaimer?: string };

export const MODE_DEFS: ModeDef[] = [
  { id: "website_summary", label: "Website Summary", disc: "general", categories: ["about", "products", "features", "pricing"],
    objectives: ["Website purpose", "Main offerings", "Target audience", "Important features", "Key findings"],
    queries: ["{s} what is it overview"], sections: ["Overview", "Main offerings", "Target audience", "Important features", "Key findings"] },
  { id: "company_profile", label: "Company Profile", disc: "company", categories: ["about", "news", "products", "services"],
    objectives: ["Company overview", "History", "Leadership when available", "Products and services", "Business model", "Funding when available", "Recent developments"],
    queries: ["{s} company history funding", "{s} latest announcements"], sections: ["Company overview", "History", "Leadership", "Products and services", "Business model", "Funding", "Recent developments"] },
  { id: "product_pricing", label: "Product & Pricing Analysis", disc: "product", categories: ["products", "features", "pricing", "docs", "faq"],
    objectives: ["Product overview", "Features", "Workflow", "Pricing tiers", "Limitations", "Target customers", "Alternatives"],
    queries: ["{s} pricing features limitations", "{s} alternatives"], sections: ["Product overview", "Features and workflow", "Pricing and plans", "Strengths", "Limitations", "Target customers", "Alternatives"] },
  { id: "competitor", label: "Competitor Research", disc: "competitor", categories: ["features", "pricing", "positioning", "case_studies"],
    objectives: ["Relevant competitors", "Product differences", "Pricing differences", "Competitive advantages", "Market positioning"],
    queries: ["{s} alternatives competitors", "{s} vs comparison pricing"], sections: ["Relevant competitors", "Product differences", "Pricing differences", "Competitive advantages", "Market positioning"] },
  { id: "comparison", label: "Website Comparison", disc: "competitor", categories: ["features", "pricing", "products", "case_studies"],
    objectives: ["Comparable offerings", "Features", "Pricing", "Target customers", "Strengths and limitations"],
    queries: ["{s} vs {o} comparison"], sections: ["Comparable offerings", "Feature comparison", "Pricing comparison", "Target customers", "Strengths and limitations"] },
  { id: "business_model", label: "Business Model Analysis", disc: "company", categories: ["pricing", "products", "about", "case_studies"],
    objectives: ["Value proposition", "Revenue streams", "Pricing strategy", "Customer segments", "Distribution channels"],
    queries: ["{s} business model revenue pricing"], sections: ["Value proposition", "Revenue streams", "Pricing strategy", "Customer segments", "Distribution channels"] },
  { id: "swot", label: "SWOT Analysis", disc: "general", categories: ["about", "products", "features", "news", "case_studies"],
    objectives: ["Strengths", "Weaknesses", "Opportunities", "Threats"],
    queries: ["{s} strengths weaknesses reviews", "{s} market competitors news"], sections: ["Strengths", "Weaknesses", "Opportunities", "Threats"] },
  { id: "positioning", label: "Market Positioning", disc: "competitor", categories: ["positioning", "products", "about", "case_studies"],
    objectives: ["Target market", "Differentiation", "Competitors", "Brand positioning"],
    queries: ["{s} market positioning competitors"], sections: ["Target market", "Differentiation", "Competitors", "Brand positioning"] },
  { id: "brand", label: "Brand Analysis", disc: "company", categories: ["about", "products", "blog", "case_studies"],
    objectives: ["Brand identity", "Messaging", "Audience", "Value proposition"],
    queries: ["{s} brand messaging reviews"], sections: ["Brand identity", "Messaging", "Audience", "Value proposition"] },
  { id: "tech_stack", label: "Technology Stack Analysis", disc: "general", categories: ["docs", "security", "features"],
    objectives: ["Detectable frameworks", "CMS", "Publicly visible integrations", "Hosting or infrastructure indicators", "Technical limitations"],
    queries: ["{s} technology stack integrations"], sections: ["Detectable frameworks", "CMS", "Visible integrations", "Hosting indicators", "Technical limitations"],
    disclaimer: "Only technologies indicated by public evidence are reported; absence of evidence is not evidence of absence." },
  { id: "trust", label: "Website Trust Analysis", disc: "company", categories: ["about", "contact", "legal", "security"],
    objectives: ["Business transparency", "Contact information", "Published policies", "Independent reputation signals", "Publicly documented concerns"],
    queries: ["{s} reviews legitimate complaints", "{s} company registration contact"], sections: ["Business transparency", "Contact information", "Published policies", "Independent reputation signals", "Publicly documented concerns"],
    disclaimer: "This is not a security audit and does not declare the website safe or unsafe." },
  { id: "custom", label: "Custom Research", disc: "general", categories: ["about", "products", "features", "pricing", "docs"],
    objectives: [], queries: ["{s}"], sections: ["Findings"] },
];
export const MODE_LABELS = MODE_DEFS.map((m) => m.label);
export const modeByLabel = (l: string) => MODE_DEFS.find((m) => m.label === l || m.id === l);
export const modeDef = (id: ModeId) => MODE_DEFS.find((m) => m.id === id)!;
void MODE_IDS;

export type Question = { id: string; label: string; kind: "text" | "choice"; options?: string[]; modes?: ModeId[] };
export const QUESTIONS: Question[] = [
  { id: "objective", label: "What do you most want to learn?", kind: "text" },
  { id: "audience", label: "Who is this report for?", kind: "choice", options: ["Myself", "Team or stakeholders", "Investors", "Customers"] },
  { id: "interests", label: "Areas of special interest (optional)", kind: "text" },
  { id: "competitors", label: "Competitor names or URLs to include", kind: "text", modes: ["competitor", "comparison", "swot", "positioning"] },
  { id: "detail", label: "Desired report detail", kind: "choice", options: ["Concise", "Standard", "Detailed"] },
];
export const questionsFor = (m: ModeId) => QUESTIONS.filter((q) => !q.modes || q.modes.includes(m));

export function hostOf(u: string) {
  try { return new URL(/^https?:\/\//i.test(u) ? u : "https://" + u).hostname.replace(/^www\./, ""); } catch { return u; }
}
export function extraSites(req: RequestInput): string[] {
  const fromAnswers = req.mode === "comparison" ? (req.answers?.competitors ?? "").split(/[\s,]+/).filter((t) => /\.[a-z]{2,}/i.test(t)) : [];
  return [...new Set([...(req.extraUrls ?? []), ...fromAnswers])].slice(0, 2);
}
export const BUDGETS = { quick: { pages: 3, searches: 1, aiAttempts: 2, pdfs: 1 }, standard: { pages: 8, searches: 3, aiAttempts: 3, pdfs: 2 }, deep: { pages: 15, searches: 5, aiAttempts: 5, pdfs: 4 } } as const;

/** Deterministic plan. No AI call is made to generate standard objectives, queries or questions. */
export function buildPlan(req: RequestInput): Plan {
  const def = modeDef(req.mode); const a = req.answers ?? {}; const depth = req.depth ?? "standard";
  const sites = [req.url, ...extraSites(req)]; const s = hostOf(req.url); const o = sites[1] ? hostOf(sites[1]) : "";
  const instruction = (req.question || a.objective || "").trim();
  const topics = [...def.objectives];
  if (instruction) topics.unshift(instruction);
  if (a.interests?.trim()) topics.push(a.interests.trim());
  if (!topics.length) topics.push(`Overview of ${s}`);
  let queries = def.queries.map((q) => q.replace("{s}", s).replace("{o}", o)).filter((q) => !q.includes("{o}"));
  if (req.mode === "comparison" && !o) queries = [`${s} comparison features pricing`];
  if (req.mode === "custom") queries = [instruction ? `${s} ${instruction}` : s];
  else if (a.interests?.trim() && queries.length < 3) queries.push(`${s} ${a.interests.trim()}`);
  if (a.competitors?.trim() && ["competitor", "swot", "positioning"].includes(req.mode)) queries.push(`${s} vs ${a.competitors.trim().split(/[,\s]+/)[0]}`);
  const dedup = (x: string[]) => [...new Map(x.map((v) => [v.toLowerCase().replace(/\s+/g, " "), v])).values()];
  const e = req.plan ?? {};
  const b = BUDGETS[depth];
  return {
    objective: e.objective ?? (instruction || `${def.label} of ${s}`), mode: req.mode, modeLabel: def.label, sites,
    topics: dedup(e.topics ?? topics), priorityCategories: def.categories,
    searchQueries: dedup(e.searchQueries ?? queries).slice(0, b.searches), sections: dedup(e.sections ?? def.sections),
    budget: { ...b }, options: { external: req.external ?? true, pdf: req.pdf ?? true },
    detail: (a.detail || "Standard"), notes: [
      a.audience ? `Audience: ${a.audience}` : "",
      req.language && req.language !== "English" ? `Language: ${req.language}` : "",
      req.tone && req.tone !== "Neutral" ? `Writing tone: ${req.tone}` : "",
      def.disclaimer ?? "",
    ].filter(Boolean),
  };
}
