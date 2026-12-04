// Local non-sensitive user preferences (localStorage). Never stores API keys or secrets.
import { z } from "zod";
import type { TemplateId } from "./doc";
import { CITATION_IDS, DEPTH_IDS, LENGTH_IDS, MODE_IDS } from "./schema";

export const LANGUAGES = ["English", "Auto", "Spanish", "French", "German", "Portuguese"] as const;
export const TONES = ["Neutral", "Executive", "Technical", "Academic"] as const;
export const TEMPLATE_IDS = ["minimal", "professional", "academic", "corporate", "technology", "editorial"] as const;
export const REPORT_LENGTH_LABELS = ["Concise", "Standard", "Detailed", "Comprehensive", "Custom"] as const;

export const PersistedExportPrefsSchema = z.object({
  format: z.enum(["pdf", "markdown", "html", "json"]).default("pdf"),
  includeSummary: z.boolean().default(true),
  includeToc: z.boolean().default(true),
  includeMethodology: z.boolean().default(true),
  includeSources: z.boolean().default(true),
  includeExcerpts: z.boolean().default(false),
  includePageNumbers: z.boolean().default(true),
  includeBranding: z.boolean().default(true),
  orgName: z.string().trim().max(100).default(""),
});
export type PersistedExportPrefs = z.infer<typeof PersistedExportPrefsSchema>;

export const SettingsSchema = z.object({
  defaultMode: z.enum(MODE_IDS).default("website_summary"),
  defaultDepth: z.enum(DEPTH_IDS).default("standard"),
  defaultCitation: z.enum(CITATION_IDS).default("key"),
  defaultLength: z.enum(LENGTH_IDS).default("standard"),
  defaultCustomLength: z.string().trim().max(60).default("1200 words"),
  defaultLanguage: z.enum(LANGUAGES).default("English"),
  defaultTone: z.enum(TONES).default("Neutral"),
  defaultTemplate: z.enum(TEMPLATE_IDS).default("professional"),
  sidebarOpen: z.boolean().default(false),
  workspaceSidebarOpen: z.boolean().default(true),
  exportPrefs: PersistedExportPrefsSchema.default({
    format: "pdf",
    includeSummary: true,
    includeToc: true,
    includeMethodology: true,
    includeSources: true,
    includeExcerpts: false,
    includePageNumbers: true,
    includeBranding: true,
    orgName: "",
  }),
});
export type UserSettings = z.infer<typeof SettingsSchema>;

export const DEFAULT_SETTINGS: UserSettings = SettingsSchema.parse({});
const KEY = "awra:settings:v1";

export function loadSettings(): UserSettings {
  if (typeof window === "undefined") return DEFAULT_SETTINGS;
  try {
    const raw = window.localStorage.getItem(KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = SettingsSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : DEFAULT_SETTINGS;
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function saveSettings(next: Partial<UserSettings>): { ok: boolean; settings: UserSettings; error?: string } {
  const cur = loadSettings();
  const merged = SettingsSchema.parse({
    ...cur,
    ...next,
    exportPrefs: next.exportPrefs ? { ...cur.exportPrefs, ...next.exportPrefs } : cur.exportPrefs,
  });
  if (typeof window === "undefined") return { ok: true, settings: merged };
  try {
    window.localStorage.setItem(KEY, JSON.stringify(merged));
    return { ok: true, settings: merged };
  } catch {
    return { ok: false, settings: merged, error: "Browser storage is full or disabled." };
  }
}

export const defaultTemplateFromSettings = (): TemplateId => loadSettings().defaultTemplate;

const SESSION_TOKEN_KEY = "awra:access-token";

/** Optional deployment access token stored ONLY in sessionStorage (cleared on tab close; never stores provider API keys). */
export function loadAccessToken(): string {
  if (typeof window === "undefined") return "";
  try {
    return (window.sessionStorage.getItem(SESSION_TOKEN_KEY) ?? "").trim();
  } catch {
    return "";
  }
}

export function saveAccessToken(token: string): void {
  if (typeof window === "undefined") return;
  try {
    const clean = token.trim().slice(0, 200);
    if (clean) window.sessionStorage.setItem(SESSION_TOKEN_KEY, clean);
    else window.sessionStorage.removeItem(SESSION_TOKEN_KEY);
  } catch {
    /* ignore storage errors */
  }
}

export function accessTokenHeaders(): Record<string, string> {
  const token = loadAccessToken();
  return token ? { "x-awra-token": token } : {};
}
