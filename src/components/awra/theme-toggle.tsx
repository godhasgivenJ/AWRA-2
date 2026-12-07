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
      className="flex h-9 w-9 items-center justify-center rounded-md text-aw-muted transition-colors hover:bg-aw-elevated/70 hover:text-aw-fg"
    >
      {theme === "dark" ? <Sun size={18} strokeWidth={1.75} /> : <Moon size={18} strokeWidth={1.75} />}
    </button>
  );
}
