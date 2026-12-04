"use client";
import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown } from "lucide-react";

export function Menu<T extends string>({
  icon,
  label,
  shortLabel,
  value,
  options,
  onChange,
}: {
  icon: React.ReactNode;
  label: string;
  shortLabel?: string;
  value: T;
  options: readonly T[];
  onChange: (v: T) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={label}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            e.stopPropagation();
            setOpen((o) => !o);
          }
        }}
        className={`flex h-10 items-center gap-2 rounded-md border px-3 text-[15px] transition-colors ${
          open
            ? "border-aw-muted bg-aw-elevated text-aw-fg"
            : "border-aw-border/80 bg-aw-bg/70 text-aw-fg hover:border-aw-muted hover:bg-aw-elevated"
        }`}
      >
        <span className="shrink-0 text-aw-muted">{icon}</span>
        {shortLabel && <span className="hidden text-[13px] text-aw-muted xl:inline">{shortLabel}:</span>}
        <span className="font-medium">{value}</span>
        <ChevronDown size={15} className="shrink-0 text-aw-muted" />
      </button>
      {open && (
        <ul
          role="listbox"
          className="absolute left-0 top-11 z-30 max-h-80 w-max min-w-52 max-w-[calc(100vw-2rem)] overflow-y-auto rounded-lg border bg-aw-elevated p-1.5 shadow-xl shadow-black/30"
        >
          <li className="px-2.5 py-1.5 text-[11px] uppercase tracking-wider text-aw-muted">{label}</li>
          {options.map((o) => (
            <li key={o} role="option" aria-selected={o === value}>
              <button
                type="button"
                onClick={() => {
                  onChange(o);
                  setOpen(false);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    e.stopPropagation();
                    onChange(o);
                    setOpen(false);
                  }
                }}
                className="flex w-full items-center justify-between gap-4 whitespace-nowrap rounded-md px-2.5 py-2 text-left text-[15px] transition-colors hover:bg-aw-surface"
              >
                <span>{o}</span>
                {o === value && <Check size={16} className="shrink-0 text-aw-accent" />}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
