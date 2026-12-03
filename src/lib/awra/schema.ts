// Client-safe shared types/schemas (no Node imports).
import { z } from "zod";

export const MODE_IDS = ["website_summary", "company_profile", "product_pricing", "competitor", "comparison", "business_model", "swot", "positioning", "brand", "tech_stack", "trust", "custom"] as const;
export type ModeId = (typeof MODE_IDS)[number];
export const DEPTH_IDS = ["quick", "standard", "deep"] as const;
export const CITATION_IDS = ["list", "key", "full"] as const;

export const PlanEditsSchema = z.object({
  objective: z.string().trim().max(500).optional(),
  topics: z.array(z.string().trim().min(1).max(300)).max(12).optional(),
  searchQueries: z.array(z.string().trim().min(1).max(200)).max(5).optional(),
  sections: z.array(z.string().trim().min(1).max(100)).max(14).optional(),
});
export type PlanEdits = z.infer<typeof PlanEditsSchema>;

export const RequestSchema = z.object({
  url: z.string().trim().min(3).max(2000),
  extraUrls: z.array(z.string().trim().max(2000)).max(2).default([]),
  mode: z.enum(MODE_IDS),
  depth: z.enum(DEPTH_IDS).default("standard"),
  question: z.string().trim().max(1000).default(""),
  citation: z.enum(CITATION_IDS).default("key"),
  external: z.boolean().default(true),
  pdf: z.boolean().default(true),
  language: z.string().trim().max(40).default("English"),
  tone: z.string().trim().max(40).default("Neutral"),
  answers: z.record(z.string().max(30), z.string().max(500)).default({}),
  plan: PlanEditsSchema.optional(),
});
export type ResearchRequest = z.infer<typeof RequestSchema>;
export type RequestInput = z.input<typeof RequestSchema>;

export type Plan = {
  objective: string; mode: ModeId; modeLabel: string; sites: string[];
  topics: string[]; priorityCategories: string[]; searchQueries: string[]; sections: string[];
  budget: { pages: number; searches: number; aiAttempts: number; pdfs: number };
  options: { external: boolean; pdf: boolean }; detail: string; notes: string[];
};

// ---- Report ----
export const STATUSES = ["SUPPORTED", "CORROBORATED", "SOURCE_REPORTED", "CONFLICTING", "INFERENCE", "UNVERIFIED"] as const;
export type EvidenceStatus = (typeof STATUSES)[number];
const ids = z.array(z.string());
const cites = z.array(z.number().int());
const ref = { claimIds: ids, cites, edited: z.boolean().optional() };

export const BlockSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("paragraph"), text: z.string(), ...ref }),
  z.object({ type: z.literal("subheading"), text: z.string() }),
  z.object({ type: z.literal("quote"), text: z.string(), ...ref }),
  z.object({ type: z.enum(["bullets", "numbered"]), items: z.array(z.object({ text: z.string(), ...ref })) }),
  z.object({ type: z.literal("table"), caption: z.string().optional(), columns: z.array(z.string()), rows: z.array(z.array(z.string())), cellClaims: z.array(z.array(z.array(z.string()))).optional(), ...ref }),
  z.object({ type: z.literal("chart"), title: z.string(), unit: z.string().optional(), kind: z.enum(["bar", "line", "pie"]).optional(), data: z.array(z.object({ label: z.string(), value: z.number(), ...ref })) }),
  z.object({ type: z.literal("callout"), tone: z.enum(["note", "warning"]), text: z.string(), ...ref }),
]);
export type Block = z.infer<typeof BlockSchema>;

export const ClaimSchema = z.object({
  id: z.string(), text: z.string(), sourceIds: ids, excerpts: z.array(z.object({ sourceId: z.string(), text: z.string() })),
  status: z.enum(STATUSES), kind: z.enum(["fact", "inference"]), date: z.string().optional(), limitations: z.array(z.string()), userEdited: z.boolean().optional(),
});
export type Claim = z.infer<typeof ClaimSchema>;

export const SourceOutSchema = z.object({
  id: z.string(), n: z.number().int(), cited: z.boolean(), title: z.string(), url: z.string(), canonicalUrl: z.string(), domain: z.string(),
  type: z.string(), statementClass: z.enum(["official", "independent", "community", "search_snippet"]), origin: z.string(),
  publishedDate: z.string().optional(), accessDate: z.string(), completeness: z.enum(["full_page", "partial_page", "search_snippet_only"]),
  extractionMethod: z.string(), excerpts: z.array(z.string()),
});
export type SourceOut = z.infer<typeof SourceOutSchema>;

export const ConflictSchema = z.object({
  id: z.string(), kind: z.string(), topic: z.string(), note: z.string(),
  values: z.array(z.object({ value: z.string(), sourceId: z.string(), date: z.string().optional(), accessDate: z.string(), excerpt: z.string() })),
});
export type Conflict = z.infer<typeof ConflictSchema>;

export const ReportSchema = z.object({
  id: z.string(), title: z.string(), researchDate: z.string(), websites: z.array(z.string()), mode: z.enum(MODE_IDS), modeLabel: z.string(),
  depth: z.enum(DEPTH_IDS), citationStyle: z.enum(CITATION_IDS), status: z.enum(["complete", "partial"]), partialReason: z.string().optional(),
  executiveSummary: z.object({ text: z.string(), ...ref }),
  keyFindings: z.array(z.object({ id: z.string(), text: z.string(), ...ref })),
  sections: z.array(z.object({ id: z.string(), heading: z.string(), blocks: z.array(BlockSchema) })),
  claims: z.array(ClaimSchema), citations: z.array(z.object({ n: z.number().int(), sourceId: z.string() })),
  sources: z.array(SourceOutSchema), conflicts: z.array(ConflictSchema),
  missingInformation: z.array(z.string()), limitations: z.array(z.string()), methodology: z.array(z.string()),
  usage: z.object({
    limits: z.record(z.string(), z.number()), used: z.record(z.string(), z.number()), pagesRetrieved: z.number(), estInputTokens: z.number(),
    reportedTokens: z.number(), aiAttempts: z.array(z.object({ provider: z.string(), ok: z.boolean(), code: z.string().optional() })),
  }),
  warnings: z.array(z.string()),
});
export type Report = z.infer<typeof ReportSchema>;

export type Stage = "understanding" | "planning" | "discovering" | "extracting" | "searching" | "processing" | "analysing" | "generating" | "completed" | "partial" | "failed" | "cancelled";
export type Counters = { pagesDiscovered: number; pagesAttempted: number; pagesRetrieved: number; sources: number; used: Record<string, number>; limits: Record<string, number> };
export type ProgressEvent =
  | { type: "stage"; stage: Stage; label: string; detail?: string; counters: Counters }
  | { type: "warning"; message: string }
  | { type: "report"; report: Report }
  | { type: "error"; error: { code: string; message: string } };
