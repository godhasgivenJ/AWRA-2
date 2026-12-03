"use client";
import { Check } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { TEMPLATES, type TemplateId } from "@/lib/awra/doc";
import { MODE_DEFS } from "@/lib/awra/modes";
import type { ModeId } from "@/lib/awra/schema";
import { DEFAULT_SETTINGS, LANGUAGES, loadSettings, saveSettings, TONES, type UserSettings } from "@/lib/awra/settings";
import { useAwraTheme } from "./awra-root";
import { ProviderStatus } from "./provider-status";
import { ThemeToggle } from "./theme-toggle";
import { Wordmark } from "./wordmark";

export function SettingsView() {
  const { theme, toggle } = useAwraTheme();
  const [s, setS] = useState<UserSettings>(DEFAULT_SETTINGS);
  const [savedMsg, setSavedMsg] = useState("");

  useEffect(() => {
    setS(loadSettings());
  }, []);

  function update(patch: Partial<UserSettings>) {
    const res = saveSettings(patch);
    setS(res.settings);
    setSavedMsg(res.ok ? "Saved locally" : res.error ?? "Unable to save");
    setTimeout(() => setSavedMsg(""), 1500);
  }

  return (
    <div className="flex min-h-screen flex-col text-sm">
      <header className="flex h-12 items-center justify-between border-b px-4">
        <Wordmark />
        <nav className="flex items-center gap-1 text-xs text-aw-muted">
          <Link href="/awra" className="rounded px-2 py-1 hover:bg-aw-elevated hover:text-aw-fg">Home</Link>
          <Link href="/awra/history" className="rounded px-2 py-1 hover:bg-aw-elevated hover:text-aw-fg">History</Link>
          <Link href="/awra/settings" className="rounded bg-aw-elevated px-2 py-1 text-aw-fg">Settings</Link>
          <ThemeToggle />
        </nav>
      </header>

      <main className="mx-auto w-full max-w-2xl flex-1 space-y-6 px-4 py-8">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-2xl font-medium tracking-[-0.025em]">Settings</h1>
            <p className="mt-1 text-xs text-aw-muted">Non-sensitive preferences stored locally in this browser. API keys stay server-side in environment variables.</p>
          </div>
          {savedMsg && (
            <span className="flex items-center gap-1 text-xs text-aw-accent">
              <Check size={13} />
              {savedMsg}
            </span>
          )}
        </div>

        <section className="space-y-3 rounded-lg border bg-aw-surface p-4 text-xs">
          <h2 className="text-sm font-medium text-aw-fg">Research & document defaults</h2>
          <label className="flex items-center justify-between gap-4">
            <span className="text-aw-muted">Default research mode</span>
            <select value={s.defaultMode} onChange={(e) => update({ defaultMode: e.target.value as ModeId })} className="h-8 rounded border bg-aw-bg px-2.5 text-aw-fg">
              {MODE_DEFS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
            </select>
          </label>
          <label className="flex items-center justify-between gap-4">
            <span className="text-aw-muted">Default research depth</span>
            <select value={s.defaultDepth} onChange={(e) => update({ defaultDepth: e.target.value as UserSettings["defaultDepth"] })} className="h-8 rounded border bg-aw-bg px-2.5 text-aw-fg">
              <option value="quick">Quick</option>
              <option value="standard">Standard</option>
              <option value="deep">Deep</option>
            </select>
          </label>
          <label className="flex items-center justify-between gap-4">
            <span className="text-aw-muted">Default citation level</span>
            <select value={s.defaultCitation} onChange={(e) => update({ defaultCitation: e.target.value as UserSettings["defaultCitation"] })} className="h-8 rounded border bg-aw-bg px-2.5 text-aw-fg">
              <option value="key">Key claims cited</option>
              <option value="full">Fully cited</option>
              <option value="list">Source list only</option>
            </select>
          </label>
          <label className="flex items-center justify-between gap-4">
            <span className="text-aw-muted">Default output language</span>
            <select value={s.defaultLanguage} onChange={(e) => update({ defaultLanguage: e.target.value as UserSettings["defaultLanguage"] })} className="h-8 rounded border bg-aw-bg px-2.5 text-aw-fg">
              {LANGUAGES.map((l) => <option key={l} value={l}>{l}</option>)}
            </select>
          </label>
          <label className="flex items-center justify-between gap-4">
            <span className="text-aw-muted">Default writing tone</span>
            <select value={s.defaultTone} onChange={(e) => update({ defaultTone: e.target.value as UserSettings["defaultTone"] })} className="h-8 rounded border bg-aw-bg px-2.5 text-aw-fg">
              {TONES.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
          </label>
          <label className="flex items-center justify-between gap-4">
            <span className="text-aw-muted">Default document template</span>
            <select value={s.defaultTemplate} onChange={(e) => update({ defaultTemplate: e.target.value as TemplateId })} className="h-8 rounded border bg-aw-bg px-2.5 text-aw-fg">
              {(Object.keys(TEMPLATES) as TemplateId[]).map((t) => <option key={t} value={t}>{TEMPLATES[t].label}</option>)}
            </select>
          </label>
          <div className="flex items-center justify-between gap-4">
            <span className="text-aw-muted">Interface theme</span>
            <button type="button" onClick={toggle} className="h-8 rounded border bg-aw-bg px-3 text-aw-fg hover:bg-aw-elevated">
              {theme === "dark" ? "Dark (switch to Light)" : "Light (switch to Dark)"}
            </button>
          </div>
        </section>

        <section className="rounded-lg border bg-aw-surface p-4 text-xs text-aw-muted">
          <ProviderStatus />
        </section>
      </main>
    </div>
  );
}
