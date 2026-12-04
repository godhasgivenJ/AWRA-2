"use client";
import { Moon, Sun } from "lucide-react";
import { useAwraTheme } from "./awra-root";

export function ThemeToggle() {
  const { theme, toggle } = useAwraTheme();
  return (
    <button
      type="button"
      onClick={toggle}
      aria-label="Toggle theme"
      title={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
      className="flex h-9 w-9 items-center justify-center rounded-md border bg-aw-surface/85 text-aw-muted backdrop-blur-sm transition-colors hover:bg-aw-elevated hover:text-aw-fg"
    >
      {theme === "dark" ? <Sun size={19} /> : <Moon size={19} />}
    </button>
  );
}
