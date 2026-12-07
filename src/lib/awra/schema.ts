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

export const ENTITY_TYPES = [
  "company",
  "saas_company",
  "ad_funded_platform",
  "ecommerce_business",
  "government_organization",
  "educational_institution",
  "media_publisher",
  "nonprofit",
  "product",
  "individual",
  "organization",
  "software_repository",
  "publication",
  "marketplace_listing",
  "community_platform",
] as const;
export type EntityType = (typeof ENTITY_TYPES)[number];

export const SOURCE_OWNERSHIP_CATEGORIES = [
  "TARGET_OFFICIAL",
  "PARENT_COMPANY_OFFICIAL",
  "OFFICIAL_DOCUMENTATION",
  "THIRD_PARTY_REPORTING",
  "THIRD_PARTY_ANALYSIS",
  "CUSTOMER_REVIEW",
  "COMMUNITY_CONTENT",
  "USER_GENERATED_REPOSITORY",
  "PARTNER_OR_VENDOR",
  "UNKNOWN",
] as const;
export type SourceOwnershipCategory = (typeof SOURCE_OWNERSHIP_CATEGORIES)[number];

export const RELEVANCE_OUTCOMES = [
  "DIRECTLY_RELEVANT",
  "SUPPORTING_CONTEXT",
  "LOW_RELEVANCE",
  "OFF_TOPIC",
  "INVALID_CONTENT",
] as const;
export type RelevanceOutcome = (typeof RELEVANCE_OUTCOMES)[number];

export const TargetEntitySchema = z.object({
  url: z.string(),
  domain: z.string(),
  name: z.string(),
  kind: z.enum(ENTITY_KINDS),
  entityType: z.enum(ENTITY_TYPES).optional(),
  isPlatformHosted: z.boolean(),
  hostPlatform: z.string().optional(),
  handle: z.string().optional(),
  parent: z.string().optional(),
  parentCompany: z.string().optional(),
  aliases: z.array(z.string()).default([]),
  officialDomains: z.array(z.string()).default([]),
  confirmedOrgAccounts: z.array(z.string()).default([]),
  profileIdentifiers: z.array(z.string()).default([]),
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

export const ResearchObjectiveSchema = z.object({
  id: z.string().trim().min(1).max(60),
  text: z.string().trim().min(1).max(320),
  source: z.enum(["mode_default", "user_added", "user_edited"]).default("mode_default"),
  priority: z.enum(["high", "medium", "low"]).default("medium"),
  removed: z.boolean().default(false),
  questions: z.array(z.string().trim().min(1).max(240)).max(8).default([]),
  sectionMapping: z.array(z.string().trim().min(1).max(140)).max(6).default([]),
});
export type ResearchObjective = z.infer<typeof ResearchObjectiveSchema>;

export const PlannedQuerySchema = z.object({
  query: z.string().trim().min(1).max(260),
  objectiveIds: z.array(z.string()).default([]),
  targetEntity: z.string(),
  researchQuestion: z.string(),
  intendedSourceCategory: z.enum(SOURCE_OWNERSHIP_CATEGORIES).default("UNKNOWN"),
});
export type PlannedQuery = z.infer<typeof PlannedQuerySchema>;

export const PLAN_SCOPE_ACTIONS = [
  "merge",
  "add_objective",
  "edit_objective",
  "add_section",
  "regenerate_section",
  "replace_scope",
] as const;
export type PlanScopeAction = (typeof PLAN_SCOPE_ACTIONS)[number];

export const PlanEditsSchema = z.object({
  objective: z.string().trim().max(500).optional(),
  targetSubject: z.string().trim().max(160).optional(),
  topics: z.array(z.string().trim().min(1).max(300)).max(40).optional(),
  objectives: z.array(ResearchObjectiveSchema).max(45).optional(),
  addedObjectives: z.array(z.string().trim().min(1).max(300)).max(20).optional(),
  removedObjectiveIds: z.array(z.string().trim().min(1).max(60)).max(40).optional(),
  addedSections: z.array(z.string().trim().min(1).max(140)).max(15).optional(),
  scopeAction: z.enum(PLAN_SCOPE_ACTIONS).optional(),
  searchQueries: z.array(z.string().trim().min(1).max(260)).max(12).optional(),
  sections: z.array(z.string().trim().min(1).max(140)).max(30).optional(),
});
export type PlanEdits = z.infer<typeof PlanEditsSchema>;

export const RequestSchema = z.object({
  sessionId: z.string().trim().max(80).optional(),
  contextKey: z.string().trim().max(600).optional(),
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

export const ObjectiveClarificationSchema = z.object({
  objectiveId: z.string().optional(),
  objectiveText: z.string(),
  reason: z.string(),
  suggestedInterpretations: z.array(z.string()),
  confirmed: z.boolean().optional(),
});
export type ObjectiveClarification = z.infer<typeof ObjectiveClarificationSchema>;

export const PlanSchema = z.object({
  sessionId: z.string().optional(),
  contextKey: z.string().optional(),
  objective: z.string(),
  mode: z.enum(MODE_IDS),
  modeLabel: z.string(),
  sites: z.array(z.string()),
  urlRelationship: z.enum(URL_RELATIONSHIP_IDS).optional(),
  targetSubject: z.string().optional(),
  targetEntities: z.array(TargetEntitySchema).optional(),
  entityProfileSummary: z.string().optional(),
  objectiveClarifications: z.array(ObjectiveClarificationSchema).optional(),
  suggestedMode: z.object({ id: z.enum(MODE_IDS), label: z.string(), reason: z.string() }).optional(),
  topics: z.array(z.string()),
  objectives: z.array(ResearchObjectiveSchema).optional(),
  plannedQueries: z.array(PlannedQuerySchema).optional(),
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

export const DOCUMENT_PURPOSES = [
  "corporate_page",
  "brand_guidelines",
  "product_documentation",
  "sample_or_template_repo",
  "community_resource",
  "news_or_analysis",
  "customer_review",
  "unknown",
] as const;
export type DocumentPurpose = (typeof DOCUMENT_PURPOSES)[number];

export const SOURCE_AUTHORITY_TIERS = ["primary", "high", "standard", "low", "suspicious"] as const;
export type SourceAuthorityTier = (typeof SOURCE_AUTHORITY_TIERS)[number];

export const SourceOutSchema = z.object({
  id: z.string(),
  n: z.number().int(),
  cited: z.boolean(),
  title: z.string(),
  url: z.string(),
  canonicalUrl: z.string(),
  domain: z.string(),
  hostingDomain: z.string().optional(),
  publisher: z.string().optional(),
  contentAuthor: z.string().optional(),
  ownership: z.enum(SOURCE_OWNERSHIP_CATEGORIES).optional(),
  documentPurpose: z.enum(DOCUMENT_PURPOSES).optional(),
  authorityTier: z.enum(SOURCE_AUTHORITY_TIERS).optional(),
  authorityNotes: z.array(z.string()).optional(),
  provenance: z.string().optional(),
  relevanceOutcome: z.enum(RELEVANCE_OUTCOMES).optional(),
  relevanceReason: z.string().optional(),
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

export const EvidenceMatrixEntrySchema = z.object({
  objectiveId: z.string(),
  objective: z.string(),
  priority: z.enum(["high", "medium", "low"]),
  questions: z.array(z.string()),
  sectionMapping: z.array(z.string()),
  sourceIds: z.array(z.string()),
  passageIds: z.array(z.string()),
  extractedDates: z.array(z.string()),
  extractedNumbers: z.array(z.string()),
  quotations: z.array(z.string()),
  conflictingEvidence: z.array(z.string()),
  coverage: z.enum(["covered", "partially_covered", "uncovered", "conflicting"]),
  evidenceStrength: z.enum(["strong", "moderate", "weak", "none"]).optional(),
  independentSourceCount: z.number().int().optional(),
  supportedQuestions: z.array(z.string()).optional(),
  partiallySupportedQuestions: z.array(z.string()).optional(),
  unansweredQuestions: z.array(z.string()),
});
export type EvidenceMatrixEntry = z.infer<typeof EvidenceMatrixEntrySchema>;

export const UsageAccountingSchema = z.object({
  liveSearchAttempts: z.number().int(),
  cachedSearchReuses: z.number().int(),
  pageRetrievalAttempts: z.number().int(),
  cachedPageReuses: z.number().int(),
  fullPageRetrievals: z.number().int(),
  partialPageRetrievals: z.number().int(),
  snippetOnlySources: z.number().int(),
  invalidSources: z.number().int(),
  offTopicSources: z.number().int(),
  duplicateSources: z.number().int(),
  sourcesUsedInSynthesis: z.number().int(),
  aiRequestAttempts: z.number().int(),
  availabilityChecks: z.number().int().optional(),
});
export type UsageAccounting = z.infer<typeof UsageAccountingSchema>;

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

export const AI_REQUEST_PURPOSES = [
  "availability_check",
  "research_planning",
  "evidence_analysis",
  "report_synthesis",
  "section_continuation",
  "report_recovery",
] as const;
export type AiRequestPurpose = (typeof AI_REQUEST_PURPOSES)[number];

export const AiAttemptSchema = z.object({
  attempt: z.number().int().optional(),
  provider: z.string(),
  model: z.string().optional(),
  respondingModel: z.string().optional(),
  purpose: z.enum(AI_REQUEST_PURPOSES).optional(),
  ok: z.boolean(),
  code: z.string().optional(),
  status: z.number().int().optional(),
  providerCode: z.string().optional(),
  invalidField: z.string().optional(),
  message: z.string().optional(),
  latencyMs: z.number().optional(),
  inputTokens: z.number().int().optional(),
  outputTokens: z.number().int().optional(),
  totalTokens: z.number().int().optional(),
  estimatedInputTokens: z.number().int().optional(),
  timestamp: z.string().optional(),
});

export const ModelContributionSchema = z.object({
  provider: z.string(),
  requestedModel: z.string(),
  respondingModel: z.string().optional(),
  purposes: z.array(z.enum(AI_REQUEST_PURPOSES)),
  successfulRequests: z.number().int(),
  failedRequests: z.number().int(),
  inputTokens: z.number().int().optional(),
  outputTokens: z.number().int().optional(),
  totalTokens: z.number().int().optional(),
  estimatedInputTokens: z.number().int(),
});
export type ModelContribution = z.infer<typeof ModelContributionSchema>;

export const ResearchProviderTelemetrySchema = z.object({
  searchProvidersUsed: z.array(z.string()),
  extractionProvidersUsed: z.array(z.string()),
  tavilySearches: z.number().int(),
  firecrawlSearches: z.number().int(),
  cachedSearchReuses: z.number().int(),
  nativeFetchReads: z.number().int(),
  cheerioExtractions: z.number().int(),
  jinaReaderExtractions: z.number().int(),
  firecrawlExtractions: z.number().int(),
  cachedWebsiteReads: z.number().int(),
  searchAttempts: z.number().int(),
  websiteRetrievalAttempts: z.number().int(),
  successfulPageReads: z.number().int(),
  failedPageReads: z.number().int(),
  snippetOnlyEvidence: z.number().int(),
  externalExtractionFallbacks: z.number().int(),
});
export type ResearchProviderTelemetry = z.infer<typeof ResearchProviderTelemetrySchema>;

export const GenerationTelemetrySchema = z.object({
  generatedAt: z.string(),
  totalDurationMs: z.number().int().min(0),
  primaryProvider: z.string().optional(),
  primaryRequestedModel: z.string().optional(),
  primaryRespondingModel: z.string().optional(),
  executionOrder: z.array(z.string()),
  contributingModels: z.array(ModelContributionSchema),
  recoveryAttempts: z.number().int().min(0),
  totalAiRequests: z.number().int().min(0),
  successfulAiRequests: z.number().int().min(0),
  failedAiRequests: z.number().int().min(0),
  actualInputTokens: z.number().int().optional(),
  actualOutputTokens: z.number().int().optional(),
  actualTotalTokens: z.number().int().optional(),
  estimatedInputTokens: z.number().int().min(0),
  requestsByPurpose: z.record(z.string(), z.number().int()),
  attempts: z.array(AiAttemptSchema),
  researchProviders: ResearchProviderTelemetrySchema,
});
export type GenerationTelemetry = z.infer<typeof GenerationTelemetrySchema>;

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

export const QualityGateCategorySchema = z.object({
  id: z.string(),
  label: z.string(),
  score: z.number(),
  maxScore: z.number(),
  method: z.enum(["deterministic", "mixed", "heuristic"]),
  summary: z.string(),
});

export const QualityGateDimensionSchema = z.object({
  id: z.string(),
  label: z.string(),
  score: z.number(),
  maxScore: z.number(),
  method: z.enum(["deterministic", "mixed", "heuristic"]),
  summary: z.string(),
});

export const QualityGateResultSchema = z.object({
  passed: z.boolean(),
  verdict: z.enum(["PASS", "PARTIAL", "FAILED"]).optional(),
  score: z.number(),
  threshold: z.number(),
  disclaimer: z.string(),
  categories: z.array(QualityGateCategorySchema),
  dimensions: z.array(QualityGateDimensionSchema).optional(),
  passedChecks: z.array(z.string()),
  failedChecks: z.array(z.string()),
  mandatoryFailures: z.array(z.string()),
  affectedObjectives: z.array(z.string()),
  missingSections: z.array(z.string()),
  missingEvidence: z.array(z.string()),
  unusedEvidenceHighlights: z.array(z.string()),
  recommendedActions: z.array(z.string()),
});
export type QualityGateResult = z.infer<typeof QualityGateResultSchema>;

export const ReportSchema = z.object({
  id: z.string(),
  sessionId: z.string().optional(),
  title: z.string(),
  researchDate: z.string(),
  websites: z.array(z.string()),
  urlRelationship: z.enum(URL_RELATIONSHIP_IDS).optional(),
  urlCoverage: z.array(UrlCoverageSchema).optional(),
  coverageStatus: z.enum(["complete", "limited"]).optional(),
  sourceStats: z.object({ collected: z.number().int(), relevant: z.number().int(), rejected: z.number().int(), invalid: z.number().int().optional(), offTopic: z.number().int().optional(), duplicates: z.number().int().optional() }).optional(),
  evidenceMatrix: z.array(EvidenceMatrixEntrySchema).optional(),
  qualityGate: QualityGateResultSchema.optional(),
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
    accounting: UsageAccountingSchema.optional(),
  }),
  generationTelemetry: GenerationTelemetrySchema.optional(),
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
  | {
      type: "error";
      error: {
        code: string;
        message: string;
        preCollection?: boolean;
        retryAfterSeconds?: number;
        details?: string[];
      };
    };
