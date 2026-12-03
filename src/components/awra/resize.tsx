"use client";
import { useState } from "react";

const clamp = (n: number, a: number, b: number) => Math.min(b, Math.max(a, n));
export function useResize(initial: number, min: number, max: number, side: "left" | "right") {
  const [w, setW] = useState(initial);
  const onDown = (e: React.PointerEvent) => {
    e.preventDefault();
    const startX = e.clientX, startW = w;
    const move = (m: PointerEvent) => setW(clamp(startW + (side === "left" ? m.clientX - startX : startX - m.clientX), min, max));
    const up = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); };
    window.addEventListener("pointermove", move); window.addEventListener("pointerup", up);
  };
  const onKey = (e: React.KeyboardEvent) => {
    const d = e.key === "ArrowLeft" ? -16 : e.key === "ArrowRight" ? 16 : 0;
    if (d) setW((v) => clamp(v + (side === "left" ? d : -d), min, max));
  };
  return { w, onDown, onKey };
}
export function Handle({ r }: { r: ReturnType<typeof useResize> }) {
  return (
    <div role="separator" aria-orientation="vertical" tabIndex={0} onPointerDown={r.onDown} onKeyDown={r.onKey}
      className="hidden w-px shrink-0 cursor-col-resize bg-aw-border transition-colors hover:bg-aw-accent focus-visible:bg-aw-accent lg:block relative before:absolute before:inset-y-0 before:-left-1 before:-right-1 before:content-['']" />
  );
}
