"use client";
import { Check } from "lucide-react";
import { useEffect, useState } from "react";
import { TEMPLATES, type TemplateId } from "@/lib/awra/doc";
import { MODE_DEFS } from "@/lib/awra/modes";
import type { ModeId, ReportLengthId } from "@/lib/awra/schema";
import {
  DEFAULT_SETTINGS,
  LANGUAGES,
  loadSettings,
  REPORT_APPEARANCE_CONTROLS,
  saveSettings,
  TONES,
  type UserSettings,
} from "@/lib/awra/settings";
import { AppHeader } from "./app-shell";
import { useAwraTheme } from "./awra-root";
import { ProviderStatus } from "./provider-status";
import { Reveal } from "./reveal";

export function SettingsView() {
  const { theme, toggle } = useAwraTheme();
  const [s, setS] = useState<UserSettings>(DEFAULT_SETTINGS);
  const [savedMsg, setSavedMsg] = useState("");

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- hydrate local settings after mount
    setS(loadSettings());
  }, []);

  function update(patch: Partial<UserSettings>) {
    const res = saveSettings(patch);
    setS(res.settings);
    setSavedMsg(res.ok ? "Saved locally" : res.error ?? "Unable to save");
    setTimeout(() => setSavedMsg(""), 1500);
  }

  return (
    <div className="flex min-h-screen flex-col text-[15px]">
      <AppHeader />

      <main className="mx-auto w-full max-w-[840px] flex-1 space-y-6 px-6 py-10 sm:px-10">
        <Reveal>
          <div className="flex items-center justify-between gap-4 border-b border-aw-border/80 pb-5">
            <div>
              <h1 className="font-aw-serif text-[clamp(36px,3.8vw,48px)] font-normal leading-[1.05] tracking-[-0.02em]">Settings</h1>
              <p className="mt-1 text-[14.5px] text-aw-muted">
                Preferences stored locally in this browser. API keys stay server-side.
              </p>
            </div>
            {savedMsg && (
              <span className="inline-flex shrink-0 items-center gap-1.5 text-[13.5px] text-aw-accent">
                <Check size={15} />
                {savedMsg}
              </span>
            )}
          </div>
        </Reveal>

        <Reveal>
          <section className="space-y-4 rounded-xl border bg-aw-surface/92 p-6 text-[15px] backdrop-blur-md">
            <h2 className="text-[20px] font-medium text-aw-fg">Research & Document Defaults</h2>
            <label className="flex flex-wrap items-center justify-between gap-4">
              <span className="text-aw-muted">Default research mode</span>
              <select value={s.defaultMode} onChange={(e) => update({ defaultMode: e.target.value as ModeId })} className="h-10 rounded-md border bg-aw-bg px-3 text-aw-fg">
                {MODE_DEFS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
              </select>
            </label>
            <label className="flex flex-wrap items-center justify-between gap-4">
              <span className="text-aw-muted">Default research depth (evidence budget)</span>
              <select value={s.defaultDepth} onChange={(e) => update({ defaultDepth: e.target.value as UserSettings["defaultDepth"] })} className="h-10 rounded-md border bg-aw-bg px-3 text-aw-fg">
                <option value="quick">Quick</option>
                <option value="standard">Standard</option>
                <option value="deep">Deep</option>
              </select>
            </label>
            <label className="flex flex-wrap items-center justify-between gap-4">
              <span className="text-aw-muted">Default report length (written detail)</span>
              <select value={s.defaultLength} onChange={(e) => update({ defaultLength: e.target.value as ReportLengthId })} className="h-10 rounded-md border bg-aw-bg px-3 text-aw-fg">
                <option value="concise">Concise</option>
                <option value="standard">Standard</option>
                <option value="detailed">Detailed</option>
                <option value="comprehensive">Comprehensive</option>
                <option value="custom">Custom</option>
              </select>
            </label>
            {s.defaultLength === "custom" && (
              <label className="flex flex-wrap items-center justify-between gap-4">
                <span className="text-aw-muted">Custom length target</span>
                <input
                  value={s.defaultCustomLength}
                  onChange={(e) => update({ defaultCustomLength: e.target.value })}
                  placeholder="e.g. 1500 words or 5 pages"
                  maxLength={50}
                  className="h-10 w-56 rounded-md border bg-aw-bg px-3 font-aw-mono text-[14px] text-aw-fg outline-none focus:border-aw-muted"
                />
              </label>
            )}
            <label className="flex flex-wrap items-center justify-between gap-4">
              <span className="text-aw-muted">Default citation level</span>
              <select value={s.defaultCitation} onChange={(e) => update({ defaultCitation: e.target.value as UserSettings["defaultCitation"] })} className="h-10 rounded-md border bg-aw-bg px-3 text-aw-fg">
                <option value="key">Key claims cited</option>
                <option value="full">Fully cited</option>
                <option value="list">Source list only</option>
              </select>
            </label>
            <label className="flex flex-wrap items-center justify-between gap-4">
              <span className="text-aw-muted">Default output language</span>
              <select value={s.defaultLanguage} onChange={(e) => update({ defaultLanguage: e.target.value as UserSettings["defaultLanguage"] })} className="h-10 rounded-md border bg-aw-bg px-3 text-aw-fg">
                {LANGUAGES.map((l) => <option key={l} value={l}>{l}</option>)}
              </select>
            </label>
            <label className="flex flex-wrap items-center justify-between gap-4">
              <span className="text-aw-muted">Default writing tone</span>
              <select value={s.defaultTone} onChange={(e) => update({ defaultTone: e.target.value as UserSettings["defaultTone"] })} className="h-10 rounded-md border bg-aw-bg px-3 text-aw-fg">
                {TONES.map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
            </label>
            <label className="flex flex-wrap items-center justify-between gap-4">
              <span className="text-aw-muted">Default document template</span>
              <select value={s.defaultTemplate} onChange={(e) => update({ defaultTemplate: e.target.value as TemplateId })} className="h-10 rounded-md border bg-aw-bg px-3 text-aw-fg">
                {(Object.keys(TEMPLATES) as TemplateId[]).map((t) => <option key={t} value={t}>{TEMPLATES[t].label}</option>)}
              </select>
            </label>
            <div className="flex flex-wrap items-center justify-between gap-4">
              <span className="text-aw-muted">Interface theme</span>
              <button type="button" onClick={toggle} className="h-10 rounded-md border bg-aw-bg px-4 text-aw-fg transition-colors hover:bg-aw-elevated">
                {theme === "dark" ? "Dark (switch to Light)" : "Light (switch to Dark)"}
              </button>
            </div>
          </section>
        </Reveal>

        <Reveal>
          <section className="space-y-4 rounded-xl border bg-aw-surface/92 p-6 text-[15px] backdrop-blur-md">
            <h2 className="text-[20px] font-medium text-aw-fg">Export & Workspace Preferences</h2>
            <label className="flex flex-wrap items-center justify-between gap-4">
              <span className="text-aw-muted">Default organization name on exports</span>
              <input
                value={s.exportPrefs.orgName}
                onChange={(e) => update({ exportPrefs: { ...s.exportPrefs, orgName: e.target.value } })}
                placeholder="Optional organization header"
                maxLength={100}
                className="h-10 w-64 rounded-md border bg-aw-bg px-3 text-[14px] text-aw-fg outline-none focus:border-aw-muted"
              />
            </label>
            <label className="flex items-center justify-between gap-4">
              <span className="text-aw-muted">Include source appendix by default</span>
              <input
                type="checkbox"
                checked={s.exportPrefs.includeSources}
                onChange={(e) => update({ exportPrefs: { ...s.exportPrefs, includeSources: e.target.checked } })}
                className="h-4 w-4 accent-aw-accent"
              />
            </label>
            <label className="flex items-center justify-between gap-4">
              <span className="text-aw-muted">Include page numbers in PDF exports</span>
              <input
                type="checkbox"
                checked={s.exportPrefs.includePageNumbers}
                onChange={(e) => update({ exportPrefs: { ...s.exportPrefs, includePageNumbers: e.target.checked } })}
                className="h-4 w-4 accent-aw-accent"
              />
            </label>
            <label className="flex items-center justify-between gap-4">
              <span className="text-aw-muted">Include AWRA branding on exports</span>
              <input
                type="checkbox"
                checked={s.exportPrefs.includeBranding}
                onChange={(e) => update({ exportPrefs: { ...s.exportPrefs, includeBranding: e.target.checked } })}
                className="h-4 w-4 accent-aw-accent"
              />
            </label>
            <label className="flex items-center justify-between gap-4">
              <span className="text-aw-muted">Open report workspace right sidebar by default</span>
              <input
                type="checkbox"
                checked={s.workspaceSidebarOpen}
                onChange={(e) => update({ workspaceSidebarOpen: e.target.checked })}
                className="h-4 w-4 accent-aw-accent"
              />
            </label>
            <div className="space-y-3 border-t border-aw-border/70 pt-4">
              <h3 className="text-[16px] font-medium text-aw-fg">Report appearance</h3>
              {REPORT_APPEARANCE_CONTROLS.map((ctrl) => (
                <label key={ctrl.key} className="flex items-center justify-between gap-4">
                  <span className="text-aw-muted">{ctrl.label}</span>
                  <input
                    type="checkbox"
                    checked={s.reportAppearance[ctrl.key]}
                    onChange={(e) =>
                      update({
                        reportAppearance: {
                          ...s.reportAppearance,
                          [ctrl.key]: e.target.checked,
                        },
                      })
                    }
                    className="h-4 w-4 accent-aw-accent"
                  />
                </label>
              ))}
            </div>
          </section>
        </Reveal>

        <Reveal>
          <section className="rounded-xl border bg-aw-surface/92 p-6 text-[14px] text-aw-muted backdrop-blur-md">
            <ProviderStatus />
          </section>
        </Reveal>
      </main>
    </div>
  );
}
