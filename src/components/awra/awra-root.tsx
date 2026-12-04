"use client";
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { loadSettings, saveSettings } from "@/lib/awra/settings";
import { AsciiForest, type ResearchActivity } from "./ascii-forest";

type Theme = "dark" | "light";
const ThemeCtx = createContext<{ theme: Theme; toggle: () => void }>({ theme: "dark", toggle: () => {} });
export const useAwraTheme = () => useContext(ThemeCtx);

const IDLE_ACTIVITY: ResearchActivity = { active: false, stageIndex: 0 };
const ActivityCtx = createContext<{
  activity: ResearchActivity;
  setActivity: (a: ResearchActivity) => void;
  sidebarOpen: boolean;
  setSidebarOpen: React.Dispatch<React.SetStateAction<boolean>>;
}>({
  activity: IDLE_ACTIVITY,
  setActivity: () => {},
  sidebarOpen: false,
  setSidebarOpen: () => {},
});
export const useAwraShell = () => useContext(ActivityCtx);

export function AwraRoot({ children }: { children: React.ReactNode }) {
  const [theme, setTheme] = useState<Theme>("dark");
  const [activity, setActivityState] = useState<ResearchActivity>(IDLE_ACTIVITY);
  const [sidebarOpen, setSidebarOpenState] = useState(false);

  // Hydrate persisted theme & sidebar state on startup without SSR hydration mismatch
  useEffect(() => {
    const t = localStorage.getItem("awra-theme");
    // eslint-disable-next-line react-hooks/set-state-in-effect -- hydrate client localStorage preferences after mount
    if (t === "light" || t === "dark") setTheme(t);
    const prefs = loadSettings();
    setSidebarOpenState(prefs.sidebarOpen);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = theme;
  }, [theme]);

  const setSidebarOpen = useCallback<React.Dispatch<React.SetStateAction<boolean>>>((updater) => {
    setSidebarOpenState((prev) => {
      const next = typeof updater === "function" ? updater(prev) : updater;
      saveSettings({ sidebarOpen: next });
      return next;
    });
  }, []);

  const toggle = useCallback(() => {
    setTheme((p) => {
      const n = p === "dark" ? "light" : "dark";
      localStorage.setItem("awra-theme", n);
      document.documentElement.dataset.theme = n;
      document.documentElement.style.colorScheme = n;
      return n;
    });
  }, []);

  const setActivity = useCallback((next: ResearchActivity) => {
    setActivityState((prev) =>
      prev.active === next.active && prev.stageIndex === next.stageIndex && prev.stageLabel === next.stageLabel
        ? prev
        : next,
    );
  }, []);

  const themeVal = useMemo(() => ({ theme, toggle }), [theme, toggle]);
  const shellVal = useMemo(
    () => ({ activity, setActivity, sidebarOpen, setSidebarOpen }),
    [activity, setActivity, sidebarOpen, setSidebarOpen],
  );

  return (
    <ThemeCtx.Provider value={themeVal}>
      <ActivityCtx.Provider value={shellVal}>
        <div className="awra relative min-h-screen" data-theme={theme}>
          <AsciiForest theme={theme} activity={activity} />
          <div className="relative z-10 min-h-screen">{children}</div>
        </div>
      </ActivityCtx.Provider>
    </ThemeCtx.Provider>
  );
}
