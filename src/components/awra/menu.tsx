"use client";
import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown } from "lucide-react";

export function Menu<T extends string>({ icon, label, value, options, onChange }: {
  icon: React.ReactNode; label: string; value: T; options: readonly T[]; onChange: (v: T) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", esc); };
  }, [open]);
  return (
    <div ref={ref} className="relative">
      <button type="button" aria-haspopup="listbox" aria-expanded={open} aria-label={label}
        onClick={() => setOpen((o) => !o)}
        className="flex h-7 items-center gap-1.5 rounded px-2 text-xs text-aw-muted hover:bg-aw-elevated hover:text-aw-fg">
        {icon}<span>{value}</span><ChevronDown size={12} />
      </button>
      {open && (
        <ul role="listbox" className="absolute left-0 top-8 z-20 max-h-72 w-max min-w-44 max-w-[calc(100vw-2rem)] overflow-y-auto rounded-md border bg-aw-elevated p-1 shadow-lg shadow-black/20">
          <li className="px-2 py-1 text-[10px] uppercase tracking-wider text-aw-muted">{label}</li>
          {options.map((o) => (
            <li key={o} role="option" aria-selected={o === value}>
              <button type="button" onClick={() => { onChange(o); setOpen(false); }}
                className="flex w-full items-center justify-between gap-3 whitespace-nowrap rounded px-2 py-1 text-left text-xs hover:bg-aw-surface">
                <span>{o}</span>{o === value && <Check size={12} className="shrink-0 text-aw-accent" />}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
