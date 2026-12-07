// Lightweight client-side research draft persistence (localStorage only, never stores API keys).
import type { DepthId, ModeId, ReportLengthId, ResearchObjective, UrlRelationshipId } from "./schema";

export type ResearchDraft = {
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

const DRAFT_KEY = "awra.draft.v1";

function canStore(): boolean {
  return typeof window !== "undefined" && typeof window.localStorage !== "undefined";
}

export function loadResearchDraft(): ResearchDraft | null {
  if (!canStore()) return null;
  try {
    const raw = window.localStorage.getItem(DRAFT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ResearchDraft>;
    if (!parsed || typeof parsed !== "object") return null;
    return {
      url: typeof parsed.url === "string" ? parsed.url.slice(0, 2000) : "",
      extraUrls: Array.isArray(parsed.extraUrls)
        ? parsed.extraUrls.filter((u): u is string => typeof u === "string").map((u) => u.slice(0, 2000)).slice(0, 4)
        : [],
      question: typeof parsed.question === "string" ? parsed.question.slice(0, 1000) : "",
      mode: (parsed.mode as ModeId) || "website_summary",
      depth: (parsed.depth as DepthId) || "standard",
      reportLength: (parsed.reportLength as ReportLengthId) || "standard",
      customLength: typeof parsed.customLength === "string" ? parsed.customLength.slice(0, 60) : "",
      citation: parsed.citation === "full" || parsed.citation === "list" ? parsed.citation : "key",
      urlRelationship:
        parsed.urlRelationship === "compare" || parsed.urlRelationship === "primary_references"
          ? parsed.urlRelationship
          : "combined",
      language: typeof parsed.language === "string" ? parsed.language.slice(0, 40) : "English",
      audience: typeof parsed.audience === "string" ? parsed.audience.slice(0, 60) : "",
      tone: typeof parsed.tone === "string" ? parsed.tone.slice(0, 40) : "Neutral",
      external: parsed.external !== false,
      pdf: parsed.pdf !== false,
      answers:
        parsed.answers && typeof parsed.answers === "object"
          ? Object.fromEntries(
              Object.entries(parsed.answers)
                .filter(([, v]) => typeof v === "string")
                .slice(0, 12)
                .map(([k, v]) => [k.slice(0, 30), (v as string).slice(0, 500)]),
            )
          : {},
      targetSubject: typeof parsed.targetSubject === "string" ? parsed.targetSubject.slice(0, 160) : undefined,
      editedObjective: typeof parsed.editedObjective === "string" ? parsed.editedObjective.slice(0, 500) : undefined,
      editedTopics: Array.isArray(parsed.editedTopics)
        ? parsed.editedTopics.filter((t): t is string => typeof t === "string").slice(0, 40)
        : undefined,
      editedObjectives: Array.isArray(parsed.editedObjectives)
        ? (parsed.editedObjectives as ResearchObjective[]).slice(0, 45)
        : undefined,
      editedSections: Array.isArray(parsed.editedSections)
        ? parsed.editedSections.filter((s): s is string => typeof s === "string").slice(0, 30)
        : undefined,
      editedSearchQueries: Array.isArray(parsed.editedSearchQueries)
        ? parsed.editedSearchQueries.filter((q): q is string => typeof q === "string").slice(0, 12)
        : undefined,
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

export function saveResearchDraft(patch: Partial<ResearchDraft>): ResearchDraft | null {
  if (!canStore()) return null;
  try {
    const existing = loadResearchDraft();
    const next: ResearchDraft = {
      url: existing?.url ?? "",
      extraUrls: existing?.extraUrls ?? [],
      question: existing?.question ?? "",
      mode: existing?.mode ?? "website_summary",
      depth: existing?.depth ?? "standard",
      reportLength: existing?.reportLength ?? "standard",
      customLength: existing?.customLength ?? "",
      citation: existing?.citation ?? "key",
      urlRelationship: existing?.urlRelationship ?? "combined",
      language: existing?.language ?? "English",
      audience: existing?.audience ?? "",
      tone: existing?.tone ?? "Neutral",
      external: existing?.external ?? true,
      pdf: existing?.pdf ?? true,
      answers: existing?.answers ?? {},
      targetSubject: existing?.targetSubject,
      editedObjective: existing?.editedObjective,
      editedTopics: existing?.editedTopics,
      editedObjectives: existing?.editedObjectives,
      editedSections: existing?.editedSections,
      editedSearchQueries: existing?.editedSearchQueries,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    window.localStorage.setItem(DRAFT_KEY, JSON.stringify(next));
    return next;
  } catch {
    return null;
  }
}

export function clearResearchDraft(): void {
  if (!canStore()) return;
  try {
    window.localStorage.removeItem(DRAFT_KEY);
  } catch {
    /* ignore storage quota/privacy mode errors */
  }
}
