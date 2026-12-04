// Browser-local IndexedDB persistence via Dexie. Zero cloud sync, zero API calls, never stores secrets.
import Dexie, { type Table } from "dexie";
import { defaultStyle, isEvidenceOnlyReport, recite, type DocData, type DocStyle } from "./doc";
import { defaultExportOptions, parseImportedJson, type ExportOptions } from "./export";
import { hostOf } from "./modes";
import type { DepthId, ModeId, ReportLengthId } from "./schema";

export type SavedReport = {
  id: string;
  title: string;
  websites: string[];
  primaryDomain: string;
  mode: ModeId;
  modeLabel: string;
  depth: DepthId;
  reportLength?: ReportLengthId;
  customLength?: string;
  question?: string;
  createdAt: string;
  updatedAt: string;
  status: "complete" | "partial";
  analysisStatus?: "complete" | "evidence_only" | "partial_analysis";
  sourceCount: number;
  doc: DocData;
  style: DocStyle;
  exportOptions?: Partial<ExportOptions>;
};

const MAX_REPORTS = 100;

class AwraLocalDb extends Dexie {
  reports!: Table<SavedReport, string>;
  constructor() {
    super("awra_local_v1");
    this.version(1).stores({
      reports: "id, updatedAt, createdAt, mode, primaryDomain",
    });
  }
}

let dbInstance: AwraLocalDb | null = null;
export function getLocalDb(): AwraLocalDb {
  if (!dbInstance) dbInstance = new AwraLocalDb();
  return dbInstance;
}

/** Resets singleton handle (used in tests when cycling IndexedDB instances). */
export function resetLocalDbForTest() {
  dbInstance?.close();
  dbInstance = null;
}

function isQuotaError(e: unknown): boolean {
  if (!e || typeof e !== "object") return false;
  const name = String((e as { name?: unknown }).name ?? "");
  return name.includes("QuotaExceeded") || /quota/i.test(String((e as { message?: unknown }).message ?? ""));
}

export async function saveReportLocal(input: {
  doc: DocData;
  style: DocStyle;
  exportOptions?: Partial<ExportOptions>;
  createdAt?: string;
}): Promise<{ ok: true; record: SavedReport } | { ok: false; error: string; quota?: boolean }> {
  try {
    const db = getLocalDb();
    const rep = recite(input.doc.report);
    const existing = await db.reports.get(rep.id);
    if (!existing) {
      const count = await db.reports.count();
      if (count >= MAX_REPORTS) {
        return {
          ok: false,
          quota: true,
          error: `Local storage limit reached (${MAX_REPORTS} reports). Delete older reports to save new ones.`,
        };
      }
    }
    const now = new Date().toISOString();
    const analysisStatus: SavedReport["analysisStatus"] =
      rep.analysisStatus ?? (isEvidenceOnlyReport(rep) ? "evidence_only" : rep.status === "partial" ? "partial_analysis" : "complete");
    const record: SavedReport = {
      id: rep.id,
      title: rep.title,
      websites: rep.websites,
      primaryDomain: hostOf(rep.websites[0] ?? ""),
      mode: rep.mode,
      modeLabel: rep.modeLabel,
      depth: rep.depth,
      reportLength: rep.reportLength ?? existing?.reportLength ?? "standard",
      customLength: rep.customLength ?? existing?.customLength,
      question: rep.question ?? existing?.question,
      createdAt: existing?.createdAt ?? input.createdAt ?? rep.researchDate ?? now,
      updatedAt: now,
      status: rep.status,
      analysisStatus,
      sourceCount: rep.sources.length,
      doc: { report: rep, hidden: input.doc.hidden, excluded: input.doc.excluded },
      style: input.style,
      exportOptions: input.exportOptions ?? existing?.exportOptions,
    };
    await db.reports.put(record);
    // Verify write actually persisted in IndexedDB before reporting success
    const verified = await db.reports.get(rep.id);
    if (!verified || verified.updatedAt !== now) {
      return { ok: false, error: "Report could not be verified in browser IndexedDB storage." };
    }
    return { ok: true, record: verified };
  } catch (e) {
    if (isQuotaError(e)) {
      return { ok: false, quota: true, error: "Browser storage quota exceeded. Export a JSON backup or delete older reports." };
    }
    return { ok: false, error: e instanceof Error ? e.message : "Unable to save report in browser storage." };
  }
}

export async function getSavedReport(id: string): Promise<SavedReport | undefined> {
  if (!id) return undefined;
  try {
    return await getLocalDb().reports.get(id);
  } catch {
    return undefined;
  }
}

export type HistorySort = "updated" | "created" | "title" | "sources";
export type HistoryStatusFilter = "all" | "complete" | "partial";

export async function listSavedReports(
  opts: { query?: string; mode?: ModeId | "all"; status?: HistoryStatusFilter; sort?: HistorySort } = {},
): Promise<SavedReport[]> {
  try {
    const all = await getLocalDb().reports.toArray();
    const q = (opts.query ?? "").trim().toLowerCase();
    const filtered = all.filter((r) => {
      if (opts.mode && opts.mode !== "all" && r.mode !== opts.mode) return false;
      if (opts.status === "complete" && r.status !== "complete") return false;
      if (opts.status === "partial" && r.status !== "partial") return false;
      if (!q) return true;
      return (
        r.title.toLowerCase().includes(q) ||
        r.primaryDomain.toLowerCase().includes(q) ||
        r.modeLabel.toLowerCase().includes(q) ||
        r.websites.some((w) => w.toLowerCase().includes(q))
      );
    });
    const sort = opts.sort ?? "updated";
    return filtered.sort((a, b) => {
      if (sort === "title") return a.title.localeCompare(b.title);
      if (sort === "sources") return b.sourceCount - a.sourceCount || b.updatedAt.localeCompare(a.updatedAt);
      if (sort === "created") return b.createdAt.localeCompare(a.createdAt);
      return b.updatedAt.localeCompare(a.updatedAt);
    });
  } catch {
    return [];
  }
}

export async function renameSavedReport(id: string, title: string): Promise<SavedReport | undefined> {
  const clean = title.trim().slice(0, 200);
  if (!clean) return undefined;
  const cur = await getSavedReport(id);
  if (!cur) return undefined;
  const res = await saveReportLocal({
    doc: { ...cur.doc, report: { ...cur.doc.report, title: clean } },
    style: cur.style,
    exportOptions: cur.exportOptions,
    createdAt: cur.createdAt,
  });
  return res.ok ? res.record : undefined;
}

let copySeq = 0;
const freshId = (prefix: string) => `${prefix}_${Date.now().toString(36)}${(copySeq++).toString(36)}`;

export async function duplicateSavedReport(id: string): Promise<{ ok: true; record: SavedReport } | { ok: false; error: string }> {
  const cur = await getSavedReport(id);
  if (!cur) return { ok: false, error: "Report not found." };
  const newId = freshId("rpt_copy");
  const newTitle = `${cur.title} (copy)`.slice(0, 200);
  return saveReportLocal({
    doc: { ...cur.doc, report: { ...cur.doc.report, id: newId, title: newTitle } },
    style: cur.style,
    exportOptions: cur.exportOptions,
    createdAt: new Date().toISOString(),
  });
}

export async function deleteSavedReport(id: string): Promise<boolean> {
  try {
    await getLocalDb().reports.delete(id);
    return true;
  } catch {
    return false;
  }
}

/** Validates & imports an AWRA JSON backup without overwriting any existing report on ID collision. */
export async function importReportBackup(
  rawText: string,
): Promise<{ ok: true; record: SavedReport; collided: boolean } | { ok: false; error: string }> {
  let bundle;
  try {
    bundle = parseImportedJson(rawText);
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Invalid report JSON." };
  }
  const db = getLocalDb();
  const orig = bundle.doc.report;
  const existing = await db.reports.get(orig.id);
  const collided = !!existing;
  const safeId = collided ? freshId(`${orig.id.slice(0, 16)}_imp`) : orig.id;
  const safeTitle = collided && !orig.title.endsWith("(imported)") ? `${orig.title} (imported)`.slice(0, 200) : orig.title;
  const style = bundle.style ?? defaultStyle(orig.citationStyle);
  const res = await saveReportLocal({
    doc: { ...bundle.doc, report: { ...orig, id: safeId, title: safeTitle } },
    style,
    exportOptions: bundle.exportOptions ?? defaultExportOptions(style),
    createdAt: orig.researchDate,
  });
  if (!res.ok) return res;
  return { ok: true, record: res.record, collided };
}
