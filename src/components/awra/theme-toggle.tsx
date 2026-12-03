"use client";
import { Moon, Sun } from "lucide-react";
import { useAwraTheme } from "./awra-root";
export function ThemeToggle() {
  const { theme, toggle } = useAwraTheme();
  return (
    <button onClick={toggle} aria-label="Toggle theme" title="Toggle theme"
      className="flex h-7 w-7 items-center justify-center rounded text-aw-muted hover:bg-aw-elevated hover:text-aw-fg">
      {theme === "dark" ? <Sun size={15} /> : <Moon size={15} />}
    </button>
  );
}
