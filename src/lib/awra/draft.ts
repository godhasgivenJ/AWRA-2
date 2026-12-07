// Session-isolated client-side research draft & plan cache persistence (localStorage only, never stores API keys).
import type { DepthId, ModeId, ReportLengthId, ResearchObjective, UrlRelationshipId } from "./schema.ts";

export const DRAFT_SCHEMA_VERSION = 2;

export type ResearchDraft = {
  schemaVersion: number;
  sessionId: string;
  targetKey: string;
  contextKey: string;
  url: string;
  extraUrls: string[];
  question: string;
  mode: ModeId;
  depth: DepthId;
  reportLength: ReportLengthId;
  customLength: string;
  citation: "list" | "key" | "full";
  urlRelationship: UrlRelationshipId;
  language: string;
  audience: string;
  tone: string;
  external: boolean;
  pdf: boolean;
  answers: Record<string, string>;
  targetSubject?: string;
  editedObjective?: string;
  editedTopics?: string[];
  editedObjectives?: ResearchObjective[];
  editedSections?: string[];
  editedSearchQueries?: string[];
  updatedAt: string;
};

export type CachedPlanState = {
  schemaVersion: number;
  sessionId: string;
  targetKey: string;
  contextKey: string;
  targetSubject?: string;
  editedObjective?: string;
  editedTopics?: string[];
  editedObjectives?: ResearchObjective[];
  editedSections?: string[];
  editedSearchQueries?: string[];
  answers: Record<string, string>;
  updatedAt: string;
};

const LEGACY_DRAFT_KEY = "awra.draft.v1";
const DRAFT_KEY = "awra.draft.v2";
const PLAN_CACHE_KEY = "awra.planCache.v2";
const MAX_CACHED_PLANS = 8;

let sessionSeq = 0;

/** Creates a unique per-session identifier so each new research job is strictly isolated. */
export function createResearchSessionId(): string {
  sessionSeq++;
  const rand = Math.random().toString(36).slice(2, 8);
  return `sess_${Date.now().toString(36)}_${sessionSeq.toString(36)}_${rand}`;
}

/**
 * Canonical target URL normalizer that preserves distinct entity paths on the same domain.
 * - `github.com/` -> `https://github.com`
 * - `github.com/alice/` -> `https://github.com/alice`
 * - `github.com/alice/repo/` -> `https://github.com/alice/repo`
 * - `https://www.grok.com/` and `grok.com` -> `https://grok.com`
 */
export function normalizeTargetUrl(raw: string): string {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return "";
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const u = new URL(withScheme);
    const host = u.hostname.toLowerCase().replace(/^www\./, "");
    const port =
      u.port && !((u.protocol === "https:" && u.port === "443") || (u.protocol === "http:" && u.port === "80"))
        ? `:${u.port}`
        : "";
    const cleanPath = u.pathname.replace(/\/+$/, "");
    // Keep meaningful query params (sorted) while dropping tracking params
    const keptParams: [string, string][] = [];
    u.searchParams.forEach((v, k) => {
      if (!/^(utm_|ref|fbclid|gclid|mc_|source)$/i.test(k)) keptParams.push([k.toLowerCase(), v]);
    });
    keptParams.sort(([a], [b]) => a.localeCompare(b));
    const qs = keptParams.length ? `?${keptParams.map(([k, v]) => `${k}=${v}`).join("&")}` : "";
    return `https://${host}${port}${cleanPath.toLowerCase()}${qs}`;
  } catch {
    return trimmed.toLowerCase().replace(/^https?:\/\//, "https://").replace(/^https:\/\/www\./, "https://").replace(/\/+$/, "");
  }
}

/** Returns normalized, deduplicated ordered list of all submitted target URLs. */
export function normalizeTargetSet(url: string, extraUrls: string[] = []): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of [url, ...extraUrls]) {
    const norm = normalizeTargetUrl(raw);
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    out.push(norm);
  }
  return out;
}

/** Pure target identity key (distinguishes domains AND distinct paths on the same domain). */
export function buildTargetKey(url: string, extraUrls: string[] = []): string {
  return normalizeTargetSet(url, extraUrls).join("|");
}

/**
 * Full cache key for a research plan: includes schema version, normalized target URL set,
 * mode, URL relationship, depth, report length, custom instructions, and optional objectives signature.
 */
export function buildResearchContextKey(params: {
  url: string;
  extraUrls?: string[];
  mode: ModeId;
  urlRelationship?: UrlRelationshipId;
  depth?: DepthId;
  reportLength?: ReportLengthId;
  customLength?: string;
  question?: string;
  objectivesSig?: string;
}): string {
  const targetKey = buildTargetKey(params.url, params.extraUrls ?? []);
  const qNorm = (params.question ?? "").trim().toLowerCase().replace(/\s+/g, " ").slice(0, 240);
  const rel = (params.extraUrls ?? []).filter((u) => u.trim()).length > 0 ? (params.urlRelationship ?? "combined") : "single";
  const parts = [
    `v${DRAFT_SCHEMA_VERSION}`,
    `t=${targetKey}`,
    `m=${params.mode}`,
    `r=${rel}`,
    `d=${params.depth ?? "standard"}`,
    `l=${params.reportLength ?? "standard"}${params.reportLength === "custom" ? `:${(params.customLength ?? "").trim().toLowerCase()}` : ""}`,
    `q=${qNorm}`,
    ...(params.objectivesSig ? [`o=${params.objectivesSig}`] : []),
  ];
  return parts.join("::");
}

function canStore(): boolean {
  return typeof window !== "undefined" && typeof window.localStorage !== "undefined";
}

function sanitizeAnswers(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object") return {};
  return Object.fromEntries(
    Object.entries(raw as Record<string, unknown>)
      .filter(([, v]) => typeof v === "string")
      .slice(0, 12)
      .map(([k, v]) => [k.slice(0, 30), (v as string).slice(0, 500)]),
  );
}

/** Clears legacy unkeyed `awra.draft.v1` so stale cross-session plans can never re-hydrate. */
function purgeLegacyDraft(): void {
  if (!canStore()) return;
  try {
    window.localStorage.removeItem(LEGACY_DRAFT_KEY);
  } catch {
    /* ignore */
  }
}

export function loadResearchDraft(expectedTargetKey?: string): ResearchDraft | null {
  if (!canStore()) return null;
  purgeLegacyDraft();
  try {
    const raw = window.localStorage.getItem(DRAFT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ResearchDraft>;
    if (!parsed || typeof parsed !== "object") return null;
    if (parsed.schemaVersion !== DRAFT_SCHEMA_VERSION) {
      window.localStorage.removeItem(DRAFT_KEY);
      return null;
    }
    const url = typeof parsed.url === "string" ? parsed.url.slice(0, 2000) : "";
    const extraUrls = Array.isArray(parsed.extraUrls)
      ? parsed.extraUrls.filter((u): u is string => typeof u === "string").map((u) => u.slice(0, 2000)).slice(0, 4)
      : [];
    const targetKey = buildTargetKey(url, extraUrls);
    if (expectedTargetKey && targetKey !== expectedTargetKey) {
      return null;
    }
    const mode = (parsed.mode as ModeId) || "website_summary";
    const depth = (parsed.depth as DepthId) || "standard";
    const reportLength = (parsed.reportLength as ReportLengthId) || "standard";
    const customLength = typeof parsed.customLength === "string" ? parsed.customLength.slice(0, 60) : "";
    const question = typeof parsed.question === "string" ? parsed.question.slice(0, 1000) : "";
    const urlRelationship: UrlRelationshipId =
      parsed.urlRelationship === "compare" || parsed.urlRelationship === "primary_references"
        ? parsed.urlRelationship
        : "combined";
    const contextKey =
      typeof parsed.contextKey === "string" && parsed.contextKey.startsWith(`v${DRAFT_SCHEMA_VERSION}::`)
        ? parsed.contextKey
        : buildResearchContextKey({ url, extraUrls, mode, urlRelationship, depth, reportLength, customLength, question });

    // If stored targetKey disagrees with actual normalized URLs, strip any potentially stale plan fields!
    const targetMatches = !parsed.targetKey || parsed.targetKey === targetKey;

    return {
      schemaVersion: DRAFT_SCHEMA_VERSION,
      sessionId: typeof parsed.sessionId === "string" && parsed.sessionId ? parsed.sessionId : createResearchSessionId(),
      targetKey,
      contextKey,
      url,
      extraUrls,
      question,
      mode,
      depth,
      reportLength,
      customLength,
      citation: parsed.citation === "full" || parsed.citation === "list" ? parsed.citation : "key",
      urlRelationship,
      language: typeof parsed.language === "string" ? parsed.language.slice(0, 40) : "English",
      audience: typeof parsed.audience === "string" ? parsed.audience.slice(0, 60) : "",
      tone: typeof parsed.tone === "string" ? parsed.tone.slice(0, 40) : "Neutral",
      external: parsed.external !== false,
      pdf: parsed.pdf !== false,
      answers: targetMatches ? sanitizeAnswers(parsed.answers) : {},
      targetSubject: targetMatches && typeof parsed.targetSubject === "string" ? parsed.targetSubject.slice(0, 160) : undefined,
      editedObjective: targetMatches && typeof parsed.editedObjective === "string" ? parsed.editedObjective.slice(0, 500) : undefined,
      editedTopics:
        targetMatches && Array.isArray(parsed.editedTopics)
          ? parsed.editedTopics.filter((t): t is string => typeof t === "string").slice(0, 40)
          : undefined,
      editedObjectives:
        targetMatches && Array.isArray(parsed.editedObjectives)
          ? (parsed.editedObjectives as ResearchObjective[]).slice(0, 45)
          : undefined,
      editedSections:
        targetMatches && Array.isArray(parsed.editedSections)
          ? parsed.editedSections.filter((s): s is string => typeof s === "string").slice(0, 30)
          : undefined,
      editedSearchQueries:
        targetMatches && Array.isArray(parsed.editedSearchQueries)
          ? parsed.editedSearchQueries.filter((q): q is string => typeof q === "string").slice(0, 12)
          : undefined,
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

/**
 * Persists research draft with automatic cross-target invalidation:
 * Whenever the normalized target URL set changes (`existing.targetKey !== nextTargetKey`),
 * a brand-new `sessionId` is created and all previous plan edits (`targetSubject`, `editedObjective`,
 * `editedTopics`, `editedObjectives`, `editedSections`, `editedSearchQueries`, `answers`) are cleared.
 */
export function saveResearchDraft(patch: Partial<ResearchDraft>): ResearchDraft | null {
  if (!canStore()) return null;
  purgeLegacyDraft();
  try {
    const existing = loadResearchDraft();
    const nextUrl = patch.url !== undefined ? patch.url : (existing?.url ?? "");
    const nextExtraUrls = patch.extraUrls !== undefined ? patch.extraUrls : (existing?.extraUrls ?? []);
    const nextTargetKey = buildTargetKey(nextUrl, nextExtraUrls);
    const targetChanged = Boolean(existing && existing.targetKey !== nextTargetKey);
    const modeChanged = Boolean(existing && patch.mode !== undefined && existing.mode !== patch.mode);

    const nextMode: ModeId = patch.mode ?? existing?.mode ?? "website_summary";
    const nextDepth: DepthId = patch.depth ?? existing?.depth ?? "standard";
    const nextLength: ReportLengthId = patch.reportLength ?? existing?.reportLength ?? "standard";
    const nextCustomLength = patch.customLength ?? existing?.customLength ?? "";
    const nextRel: UrlRelationshipId = patch.urlRelationship ?? existing?.urlRelationship ?? "combined";
    const nextQuestion = patch.question !== undefined ? patch.question : targetChanged ? "" : (existing?.question ?? "");
    const nextContextKey = buildResearchContextKey({
      url: nextUrl,
      extraUrls: nextExtraUrls,
      mode: nextMode,
      urlRelationship: nextRel,
      depth: nextDepth,
      reportLength: nextLength,
      customLength: nextCustomLength,
      question: nextQuestion,
    });

    // Invalidate all prior plan-specific fields whenever target URLs OR mode change!
    const keepPlanFields = !targetChanged && !modeChanged;
    const nextSessionId =
      patch.sessionId ??
      (targetChanged || !existing?.sessionId ? createResearchSessionId() : existing.sessionId);

    const next: ResearchDraft = {
      schemaVersion: DRAFT_SCHEMA_VERSION,
      sessionId: nextSessionId,
      targetKey: nextTargetKey,
      contextKey: nextContextKey,
      url: nextUrl,
      extraUrls: nextExtraUrls,
      question: nextQuestion,
      mode: nextMode,
      depth: nextDepth,
      reportLength: nextLength,
      customLength: nextCustomLength,
      citation: patch.citation ?? existing?.citation ?? "key",
      urlRelationship: nextRel,
      language: patch.language ?? existing?.language ?? "English",
      audience: patch.audience !== undefined ? patch.audience : keepPlanFields ? (existing?.audience ?? "") : "",
      tone: patch.tone ?? existing?.tone ?? "Neutral",
      external: patch.external ?? existing?.external ?? true,
      pdf: patch.pdf ?? existing?.pdf ?? true,
      answers: patch.answers !== undefined ? sanitizeAnswers(patch.answers) : keepPlanFields ? (existing?.answers ?? {}) : {},
      targetSubject: patch.targetSubject !== undefined ? patch.targetSubject : keepPlanFields ? existing?.targetSubject : undefined,
      editedObjective: patch.editedObjective !== undefined ? patch.editedObjective : keepPlanFields ? existing?.editedObjective : undefined,
      editedTopics: patch.editedTopics !== undefined ? patch.editedTopics : keepPlanFields ? existing?.editedTopics : undefined,
      editedObjectives: patch.editedObjectives !== undefined ? patch.editedObjectives : keepPlanFields ? existing?.editedObjectives : undefined,
      editedSections: patch.editedSections !== undefined ? patch.editedSections : keepPlanFields ? existing?.editedSections : undefined,
      editedSearchQueries:
        patch.editedSearchQueries !== undefined ? patch.editedSearchQueries : keepPlanFields ? existing?.editedSearchQueries : undefined,
      updatedAt: new Date().toISOString(),
    };
    window.localStorage.setItem(DRAFT_KEY, JSON.stringify(next));
    return next;
  } catch {
    return null;
  }
}

function readPlanCacheMap(): Record<string, CachedPlanState> {
  if (!canStore()) return {};
  try {
    const raw = window.localStorage.getItem(PLAN_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, CachedPlanState>;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

/** Loads a cached plan ONLY when schema version, targetKey, and full contextKey match strictly. */
export function loadPlanForContext(contextKey: string, expectedTargetKey: string): CachedPlanState | null {
  if (!canStore() || !contextKey || !expectedTargetKey) return null;
  const map = readPlanCacheMap();
  const entry = map[contextKey];
  if (!entry || entry.schemaVersion !== DRAFT_SCHEMA_VERSION) return null;
  if (entry.targetKey !== expectedTargetKey || entry.contextKey !== contextKey) return null;
  return entry;
}

/** Saves edited plan state strictly under its session & contextKey (refuses stale writes from obsolete sessions). */
export function saveSessionPlanDraft(
  sessionId: string,
  targetKey: string,
  contextKey: string,
  patch: Pick<
    CachedPlanState,
    "answers" | "targetSubject" | "editedObjective" | "editedTopics" | "editedObjectives" | "editedSections" | "editedSearchQueries"
  >,
): boolean {
  if (!canStore() || !sessionId || !targetKey || !contextKey) return false;
  try {
    const active = loadResearchDraft();
    // Guard against late debounced flushes from an obsolete session overwriting a newer target's active draft!
    if (active && active.targetKey && active.targetKey !== targetKey) {
      return false;
    }
    if (active && active.sessionId && active.sessionId !== sessionId && active.targetKey === targetKey) {
      // Allow updating the same target only if active session matches; ignore obsolete session timers
      return false;
    }

    const entry: CachedPlanState = {
      schemaVersion: DRAFT_SCHEMA_VERSION,
      sessionId,
      targetKey,
      contextKey,
      answers: sanitizeAnswers(patch.answers),
      targetSubject: patch.targetSubject,
      editedObjective: patch.editedObjective,
      editedTopics: patch.editedTopics,
      editedObjectives: patch.editedObjectives,
      editedSections: patch.editedSections,
      editedSearchQueries: patch.editedSearchQueries,
      updatedAt: new Date().toISOString(),
    };

    const map = readPlanCacheMap();
    map[contextKey] = entry;
    // Evict oldest entries beyond MAX_CACHED_PLANS
    const keys = Object.keys(map);
    if (keys.length > MAX_CACHED_PLANS) {
      keys
        .sort((a, b) => (map[a].updatedAt || "").localeCompare(map[b].updatedAt || ""))
        .slice(0, keys.length - MAX_CACHED_PLANS)
        .forEach((k) => delete map[k]);
    }
    window.localStorage.setItem(PLAN_CACHE_KEY, JSON.stringify(map));

    if (active && active.targetKey === targetKey && active.sessionId === sessionId) {
      saveResearchDraft({
        sessionId,
        answers: entry.answers,
        audience: entry.answers.audience ?? "",
        targetSubject: entry.targetSubject,
        editedObjective: entry.editedObjective,
        editedTopics: entry.editedTopics,
        editedObjectives: entry.editedObjectives,
        editedSections: entry.editedSections,
        editedSearchQueries: entry.editedSearchQueries,
      });
    }
    return true;
  } catch {
    return false;
  }
}

export function invalidatePlanForContext(contextKey: string): void {
  if (!canStore() || !contextKey) return;
  try {
    const map = readPlanCacheMap();
    if (map[contextKey]) {
      delete map[contextKey];
      window.localStorage.setItem(PLAN_CACHE_KEY, JSON.stringify(map));
    }
  } catch {
    /* ignore */
  }
}

export function clearResearchDraft(): void {
  if (!canStore()) return;
  try {
    window.localStorage.removeItem(LEGACY_DRAFT_KEY);
    window.localStorage.removeItem(DRAFT_KEY);
  } catch {
    /* ignore storage quota/privacy mode errors */
  }
}

export function clearAllPlanCaches(): void {
  if (!canStore()) return;
  try {
    window.localStorage.removeItem(LEGACY_DRAFT_KEY);
    window.localStorage.removeItem(DRAFT_KEY);
    window.localStorage.removeItem(PLAN_CACHE_KEY);
  } catch {
    /* ignore */
  }
}
