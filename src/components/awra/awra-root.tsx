"use client";
import { createContext, useCallback, useContext, useEffect, useState } from "react";

type Theme = "dark" | "light";
const Ctx = createContext<{ theme: Theme; toggle: () => void }>({ theme: "dark", toggle: () => {} });
export const useAwraTheme = () => useContext(Ctx);

export function AwraRoot({ children }: { children: React.ReactNode }) {
  const [theme, setTheme] = useState<Theme>("dark");
  useEffect(() => {
    const t = localStorage.getItem("awra-theme");
    // eslint-disable-next-line react-hooks/set-state-in-effect -- hydrate persisted theme after mount
    if (t === "light" || t === "dark") setTheme(t);
  }, []);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = theme;
  }, [theme]);
  const toggle = useCallback(() => {
    setTheme((p) => {
      const n = p === "dark" ? "light" : "dark";
      localStorage.setItem("awra-theme", n);
      return n;
    });
  }, []);
  return (
    <Ctx.Provider value={{ theme, toggle }}>
      <div className="awra min-h-screen" data-theme={theme}>{children}</div>
    </Ctx.Provider>
  );
}
