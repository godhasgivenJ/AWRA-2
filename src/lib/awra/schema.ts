// Client-safe shared types/schemas (no Node imports).
import { z } from "zod";

export const MODE_IDS = [
  "website_summary",
  "company_profile",
  "personal_profile",
  "product_pricing",
  "competitor",
  "comparison",
  "business_model",
  "swot",
  "positioning",
  "brand",
  "tech_stack",
  "trust",
  "custom",
] as const;
export type ModeId = (typeof MODE_IDS)[number];
export const DEPTH_IDS = ["quick", "standard", "deep"] as const;
export type DepthId = (typeof DEPTH_IDS)[number];
export const CITATION_IDS = ["list", "key", "full"] as const;
export const LENGTH_IDS = ["concise", "standard", "detailed", "comprehensive", "custom"] as const;
export type ReportLengthId = (typeof LENGTH_IDS)[number];
export const URL_RELATIONSHIP_IDS = ["combined", "compare", "primary_references"] as const;
export type UrlRelationshipId = (typeof URL_RELATIONSHIP_IDS)[number];

export const ENTITY_KINDS = [
  "website",
  "person_profile",
  "person_or_org_profile",
  "company_profile",
  "repository",
  "creator_profile",
  "author_profile",
  "product_listing",
  "article",
] as const;
export type EntityKind = (typeof ENTITY_KINDS)[number];

export const TargetEntitySchema = z.object({
  url: z.string(),
  domain: z.string(),
  name: z.string(),
  kind: z.enum(ENTITY_KINDS),
  isPlatformHosted: z.boolean(),
  hostPlatform: z.string().optional(),
  handle: z.string().optional(),
  parent: z.string().optional(),
  scopedPathPrefix: z.string().optional(),
  ambiguous: z.boolean().optional(),
  queryAnchor: z.string(),
  terms: z.array(z.string()),
  excludedPlatformTerms: z.array(z.string()).default([]),
});
export type TargetEntity = z.infer<typeof TargetEntitySchema>;

export const UrlCoverageSchema = z.object({
  url: z.string(),
  role: z.enum(["primary", "combined", "compared", "reference"]),
  entityName: z.string(),
  entityKind: z.enum(ENTITY_KINDS).optional(),
  pagesAttempted: z.number().int(),
  pagesRetrieved: z.number().int(),
  relevantSources: z.number().int(),
  totalSources: z.number().int(),
  accessLimitations: z.array(z.string()),
});
export type UrlCoverage = z.infer<typeof UrlCoverageSchema>;

export const PlanEditsSchema = z.object({
  objective: z.string().trim().max(500).optional(),
  targetSubject: z.string().trim().max(160).optional(),
  topics: z.array(z.string().trim().min(1).max(300)).max(40).optional(),
  searchQueries: z.array(z.string().trim().min(1).max(240)).max(8).optional(),
  sections: z.array(z.string().trim().min(1).max(140)).max(30).optional(),
});
export type PlanEdits = z.infer<typeof PlanEditsSchema>;

export const RequestSchema = z.object({
  url: z.string().trim().min(3).max(2000),
  extraUrls: z.array(z.string().trim().max(2000)).max(4).default([]),
  urlRelationship: z.enum(URL_RELATIONSHIP_IDS).default("combined"),
  targetSubject: z.string().trim().max(160).default(""),
  mode: z.enum(MODE_IDS),
  depth: z.enum(DEPTH_IDS).default("standard"),
  question: z.string().trim().max(1000).default(""),
  citation: z.enum(CITATION_IDS).default("key"),
  external: z.boolean().default(true),
  pdf: z.boolean().default(true),
  language: z.string().trim().max(40).default("English"),
  tone: z.string().trim().max(40).default("Neutral"),
  reportLength: z.enum(LENGTH_IDS).default("standard"),
  customLength: z.string().trim().max(60).default(""),
  answers: z.record(z.string().max(30), z.string().max(500)).default({}),
  plan: PlanEditsSchema.optional(),
});
export type ResearchRequest = z.infer<typeof RequestSchema>;
export type RequestInput = z.input<typeof RequestSchema>;

export const PlanSchema = z.object({
  objective: z.string(),
  mode: z.enum(MODE_IDS),
  modeLabel: z.string(),
  sites: z.array(z.string()),
  urlRelationship: z.enum(URL_RELATIONSHIP_IDS).optional(),
  targetSubject: z.string().optional(),
  targetEntities: z.array(TargetEntitySchema).optional(),
  suggestedMode: z.object({ id: z.enum(MODE_IDS), label: z.string(), reason: z.string() }).optional(),
  topics: z.array(z.string()),
  priorityCategories: z.array(z.string()),
  searchQueries: z.array(z.string()),
  sections: z.array(z.string()),
  budget: z.object({ pages: z.number(), searches: z.number(), aiAttempts: z.number(), pdfs: z.number() }),
  options: z.object({ external: z.boolean(), pdf: z.boolean() }),
  detail: z.string(),
  targetWords: z.object({ min: z.number(), max: z.number() }).optional(),
  notes: z.array(z.string()),
});
export type Plan = z.infer<typeof PlanSchema>;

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
  z.object({
    type: z.literal("table"),
    caption: z.string().optional(),
    columns: z.array(z.string()),
    rows: z.array(z.array(z.string())),
    cellClaims: z.array(z.array(z.array(z.string()))).optional(),
    ...ref,
  }),
  z.object({
    type: z.literal("chart"),
    title: z.string(),
    unit: z.string().optional(),
    kind: z.enum(["bar", "line", "pie"]).optional(),
    data: z.array(z.object({ label: z.string(), value: z.number(), ...ref })),
  }),
  z.object({ type: z.literal("callout"), tone: z.enum(["note", "warning"]), text: z.string(), ...ref }),
]);
export type Block = z.infer<typeof BlockSchema>;

export const ClaimSchema = z.object({
  id: z.string(),
  text: z.string(),
  sourceIds: ids,
  excerpts: z.array(z.object({ sourceId: z.string(), text: z.string() })),
  status: z.enum(STATUSES),
  kind: z.enum(["fact", "inference"]),
  date: z.string().optional(),
  limitations: z.array(z.string()),
  userEdited: z.boolean().optional(),
});
export type Claim = z.infer<typeof ClaimSchema>;

export const SourceOutSchema = z.object({
  id: z.string(),
  n: z.number().int(),
  cited: z.boolean(),
  title: z.string(),
  url: z.string(),
  canonicalUrl: z.string(),
  domain: z.string(),
  type: z.string(),
  statementClass: z.enum(["official", "independent", "community", "search_snippet"]),
  origin: z.string(),
  publishedDate: z.string().optional(),
  accessDate: z.string(),
  completeness: z.enum(["full_page", "partial_page", "search_snippet_only"]),
  extractionMethod: z.string(),
  excerpts: z.array(z.string()),
});
export type SourceOut = z.infer<typeof SourceOutSchema>;

export const ConflictSchema = z.object({
  id: z.string(),
  kind: z.string(),
  topic: z.string(),
  note: z.string(),
  values: z.array(
    z.object({
      value: z.string(),
      sourceId: z.string(),
      date: z.string().optional(),
      accessDate: z.string(),
      excerpt: z.string(),
    }),
  ),
});
export type Conflict = z.infer<typeof ConflictSchema>;

export const AiAttemptSchema = z.object({
  attempt: z.number().int().optional(),
  provider: z.string(),
  model: z.string().optional(),
  ok: z.boolean(),
  code: z.string().optional(),
  status: z.number().int().optional(),
  providerCode: z.string().optional(),
  invalidField: z.string().optional(),
  message: z.string().optional(),
  latencyMs: z.number().optional(),
});

export const StoredPassageSchema = z.object({
  id: z.string(),
  sourceId: z.string(),
  text: z.string().max(1200),
  kind: z.enum(["table", "price", "figure", "date", "text"]),
  score: z.number(),
});

export const RetryContextSchema = z.object({
  request: RequestSchema,
  domains: z.array(z.string().max(255)).max(5),
  passages: z.array(StoredPassageSchema).max(200),
  failures: z.array(z.object({ url: z.string().max(2000), code: z.string().max(60) })).max(40).default([]),
});
export type RetryContext = z.infer<typeof RetryContextSchema>;

export const LastAiErrorSchema = z.object({
  code: z.string(),
  message: z.string(),
  provider: z.string().optional(),
  model: z.string().optional(),
  status: z.number().int().optional(),
  providerCode: z.string().optional(),
  invalidField: z.string().optional(),
  attempt: z.number().int().optional(),
});
export type LastAiError = z.infer<typeof LastAiErrorSchema>;

export const ReportSchema = z.object({
  id: z.string(),
  title: z.string(),
  researchDate: z.string(),
  websites: z.array(z.string()),
  urlRelationship: z.enum(URL_RELATIONSHIP_IDS).optional(),
  urlCoverage: z.array(UrlCoverageSchema).optional(),
  coverageStatus: z.enum(["complete", "limited"]).optional(),
  sourceStats: z.object({ collected: z.number().int(), relevant: z.number().int(), rejected: z.number().int() }).optional(),
  mode: z.enum(MODE_IDS),
  modeLabel: z.string(),
  depth: z.enum(DEPTH_IDS),
  reportLength: z.enum(LENGTH_IDS).optional(),
  customLength: z.string().optional(),
  question: z.string().optional(),
  plan: PlanSchema.optional(),
  citationStyle: z.enum(CITATION_IDS),
  status: z.enum(["complete", "partial"]),
  analysisStatus: z.enum(["complete", "evidence_only", "partial_analysis"]).optional(),
  partialReason: z.string().optional(),
  lastError: LastAiErrorSchema.optional(),
  retryContext: RetryContextSchema.optional(),
  executiveSummary: z.object({ text: z.string(), ...ref }),
  keyFindings: z.array(z.object({ id: z.string(), text: z.string(), ...ref })),
  sections: z.array(z.object({ id: z.string(), heading: z.string(), blocks: z.array(BlockSchema) })),
  claims: z.array(ClaimSchema),
  citations: z.array(z.object({ n: z.number().int(), sourceId: z.string() })),
  sources: z.array(SourceOutSchema),
  conflicts: z.array(ConflictSchema),
  missingInformation: z.array(z.string()),
  limitations: z.array(z.string()),
  methodology: z.array(z.string()),
  usage: z.object({
    limits: z.record(z.string(), z.number()),
    used: z.record(z.string(), z.number()),
    pagesRetrieved: z.number(),
    estInputTokens: z.number(),
    reportedTokens: z.number(),
    aiAttempts: z.array(AiAttemptSchema),
  }),
  warnings: z.array(z.string()),
});
export type Report = z.infer<typeof ReportSchema>;

export type Stage =
  | "understanding"
  | "planning"
  | "discovering"
  | "extracting"
  | "searching"
  | "processing"
  | "analysing"
  | "generating"
  | "completed"
  | "partial"
  | "failed"
  | "cancelled";
export type Counters = {
  pagesDiscovered: number;
  pagesAttempted: number;
  pagesRetrieved: number;
  sources: number;
  used: Record<string, number>;
  limits: Record<string, number>;
};
export type WarningCategory = "source_noncritical" | "provider_recoverable" | "blocking";

export type ProgressEvent =
  | { type: "stage"; stage: Stage; label: string; detail?: string; counters: Counters }
  | { type: "warning"; message: string; category?: WarningCategory; userMessage?: string }
  | { type: "report"; report: Report }
  | { type: "error"; error: { code: string; message: string } };
