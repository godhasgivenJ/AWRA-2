// Local non-sensitive user preferences (localStorage). Never stores API keys or secrets.
import { z } from "zod";
import type { TemplateId } from "./doc";
import { CITATION_IDS, DEPTH_IDS, MODE_IDS } from "./schema";

export const LANGUAGES = ["English", "Auto", "Spanish", "French", "German", "Portuguese"] as const;
export const TONES = ["Neutral", "Executive", "Technical", "Academic"] as const;
export const TEMPLATE_IDS = ["minimal", "professional", "academic", "corporate", "technology", "editorial"] as const;

export const SettingsSchema = z.object({
  defaultMode: z.enum(MODE_IDS).default("website_summary"),
  defaultDepth: z.enum(DEPTH_IDS).default("standard"),
  defaultCitation: z.enum(CITATION_IDS).default("key"),
  defaultLanguage: z.enum(LANGUAGES).default("English"),
  defaultTone: z.enum(TONES).default("Neutral"),
  defaultTemplate: z.enum(TEMPLATE_IDS).default("professional"),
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
  const merged = SettingsSchema.parse({ ...loadSettings(), ...next });
  if (typeof window === "undefined") return { ok: true, settings: merged };
  try {
    window.localStorage.setItem(KEY, JSON.stringify(merged));
    return { ok: true, settings: merged };
  } catch {
    return { ok: false, settings: merged, error: "Browser storage is full or disabled." };
  }
}

export const defaultTemplateFromSettings = (): TemplateId => loadSettings().defaultTemplate;
