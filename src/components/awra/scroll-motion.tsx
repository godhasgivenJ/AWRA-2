"use client";
import { useEffect, useRef, useState } from "react";

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false);
}

const cl = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
const eo = (x: number) => 1 - Math.pow(1 - x, 3);
const eio = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);

/**
 * Shared singleton inertial scroll engine (Floo-inspired smooth rAF damping).
 * All scroll-choreographed components share ONE rAF loop that settles to 0 CPU
 * whenever scroll motion stops. Never hijacks native trackpad/wheel scrolling.
 */
type ScrollListener = (smoothY: number, viewportH: number, maxScroll: number) => void;

const listeners = new Set<ScrollListener>();
let targetY = 0;
let smoothY = 0;
let engineRaf = 0;
let engineBound = false;

function measureScrollLimits() {
  const vh = window.innerHeight || 900;
  const docH = Math.max(
    document.documentElement.scrollHeight,
    document.body?.scrollHeight ?? 0,
  );
  return { vh, maxScroll: Math.max(0, docH - vh) };
}

function notifyAll() {
  const { vh, maxScroll } = measureScrollLimits();
  listeners.forEach((fn) => fn(smoothY, vh, maxScroll));
}

function stepEngine() {
  targetY = window.scrollY;
  const diff = targetY - smoothY;
  smoothY += diff * 0.11;

  if (Math.abs(diff) < 0.25) {
    smoothY = targetY;
    notifyAll();
    engineRaf = 0;
    return;
  }

  notifyAll();
  engineRaf = requestAnimationFrame(stepEngine);
}

function wakeEngine() {
  if (!engineRaf && listeners.size > 0) {
    engineRaf = requestAnimationFrame(stepEngine);
  }
}

function subscribeSmoothScroll(fn: ScrollListener): () => void {
  if (typeof window === "undefined") return () => {};
  listeners.add(fn);

  if (!engineBound) {
    engineBound = true;
    targetY = window.scrollY;
    smoothY = targetY;
    window.addEventListener("scroll", wakeEngine, { passive: true });
    window.addEventListener("resize", wakeEngine, { passive: true });
  }

  // Immediate synced paint
  targetY = window.scrollY;
  if (!engineRaf) smoothY = targetY;
  const { vh, maxScroll } = measureScrollLimits();
  fn(smoothY, vh, maxScroll);

  return () => {
    listeners.delete(fn);
    if (listeners.size === 0 && engineBound) {
      if (engineRaf) {
        cancelAnimationFrame(engineRaf);
        engineRaf = 0;
      }
      window.removeEventListener("scroll", wakeEngine);
      window.removeEventListener("resize", wakeEngine);
      engineBound = false;
    }
  };
}

/**
 * Site-wide inertial scroll progress hairline (mounted inside AppHeader).
 * Glides smoothly across every page and fades out cleanly when at the top or non-scrollable.
 */
export function ScrollProgressBar() {
  const barRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const bar = barRef.current;
    if (!bar || prefersReducedMotion()) return;

    return subscribeSmoothScroll((y, _vh, maxScroll) => {
      if (maxScroll < 80) {
        bar.style.opacity = "0";
        bar.style.transform = "scaleX(0)";
        return;
      }
      const p = cl(y / maxScroll);
      bar.style.opacity = p > 0.004 ? "1" : "0";
      bar.style.transform = `scaleX(${p.toFixed(4)})`;
    });
  }, []);

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-x-0 bottom-0 h-[1.5px] overflow-hidden"
    >
      <div
        ref={barRef}
        className="h-full w-full origin-left bg-aw-accent/80 transition-opacity duration-200"
        style={{ transform: "scaleX(0)", opacity: 0 }}
      />
    </div>
  );
}

/**
 * Floo-inspired hero scroll-lift choreography:
 * Smoothly lifts, scales slightly, and softens the hero heading block as the user scrolls
 * downward, reversing fluidly when scrolling back up. Never pins or traps the research composer.
 */
export function ScrollHeroLift({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el || prefersReducedMotion()) return;

    const unsub = subscribeSmoothScroll((y, vh) => {
      const range = Math.max(300, Math.min(500, vh * 0.56));
      const s = cl(y / range);
      const eased = eio(s);
      const lift = -44 * eased;
      const out = 1 - eased * 0.6;
      const blurPx = eased * 4.2;
      const scale = 1 - eased * 0.02;

      if (s <= 0.001) {
        el.style.transform = "";
        el.style.opacity = "";
        el.style.filter = "";
        return;
      }
      el.style.transform = `translate3d(0, ${lift.toFixed(2)}px, 0) scale(${scale.toFixed(4)})`;
      el.style.opacity = out.toFixed(3);
      el.style.filter = blurPx > 0.06 ? `blur(${blurPx.toFixed(2)}px)` : "";
    });

    return () => {
      unsub();
      el.style.transform = "";
      el.style.opacity = "";
      el.style.filter = "";
    };
  }, []);

  return (
    <div ref={ref} className={`will-change-transform ${className}`}>
      {children}
    </div>
  );
}

/**
 * Continuous Floo-inspired inertial scroll-glide choreography for sections, cards, and editorial blocks.
 * As an element enters from the lower viewport, it smoothly glides upward from soft blur into crisp focus
 * driven by the shared inertial scroll loop — reversing gently when scrolling back up, and locking sharp
 * (zero blur, zero transform) throughout the reading zone so text selection & clicks feel effortless.
 */
export function ScrollGlide({
  children,
  className = "",
  staggerIndex = 0,
  distance = 26,
}: {
  children: React.ReactNode;
  className?: string;
  staggerIndex?: number;
  distance?: number;
}) {
  const outerRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const outer = outerRef.current;
    const inner = innerRef.current;
    if (!outer || !inner || prefersReducedMotion()) return;

    const staggerOffset = Math.min(staggerIndex, 4) * 0.045;

    const unsub = subscribeSmoothScroll((smoothScrollY, vh, maxScroll) => {
      // Measure the untransformed outer wrapper so applied translate3d never feeds back into layout
      const rawRect = outer.getBoundingClientRect();
      const scrollDelta = window.scrollY - smoothScrollY;
      const smoothTop = rawRect.top + scrollDelta;

      // Smoothly progress 0 -> 1 as the block glides from lower edge into the reading zone
      const startLine = vh * (0.99 - staggerOffset);
      const endLine = vh * (0.68 - staggerOffset);
      let raw = cl((startLine - smoothTop) / Math.max(120, startLine - endLine));

      // Guarantee elements near the bottom of any page settle cleanly to full sharpness
      if (maxScroll > 0 && smoothTop < vh * 0.96) {
        const bottomBoost = cl((smoothScrollY - (maxScroll - 140)) / 120);
        if (bottomBoost > raw) raw = bottomBoost;
      }

      const k = eo(raw);

      if (k >= 0.995) {
        inner.style.opacity = "1";
        inner.style.transform = "";
        inner.style.filter = "";
        return;
      }

      const dy = (1 - k) * distance;
      const scale = 0.985 + k * 0.015;
      const blur = (1 - k) * 4.2;
      const opacity = 0.16 + k * 0.84;

      inner.style.opacity = opacity.toFixed(3);
      inner.style.transform = `translate3d(0, ${dy.toFixed(2)}px, 0) scale(${scale.toFixed(4)})`;
      inner.style.filter = blur > 0.08 ? `blur(${blur.toFixed(2)}px)` : "";
    });

    return () => {
      unsub();
      inner.style.opacity = "";
      inner.style.transform = "";
      inner.style.filter = "";
    };
  }, [staggerIndex, distance]);

  return (
    <div ref={outerRef} className={className}>
      <div ref={innerRef} className="will-change-transform">
        {children}
      </div>
    </div>
  );
}

/** Upward clipping-mask + blur-to-sharp reveal for editorial section headings. */
export function MaskedHeading({
  children,
  className = "",
  delayMs = 0,
  id,
}: {
  children: React.ReactNode;
  className?: string;
  delayMs?: number;
  id?: string;
}) {
  const ref = useRef<HTMLHeadingElement>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (prefersReducedMotion() || typeof IntersectionObserver === "undefined") {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- immediate visibility under reduced motion
      setVisible(true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisible(true);
          io.disconnect();
        }
      },
      { threshold: 0.12, rootMargin: "0px 0px -20px 0px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  return (
    <h2 ref={ref} id={id} className={`aw-mask-wrap ${className}`}>
      <span
        style={delayMs > 0 ? { transitionDelay: `${Math.min(delayMs, 260)}ms` } : undefined}
        className={`aw-mask-line ${visible ? "aw-visible" : ""}`}
      >
        {children}
      </span>
    </h2>
  );
}

/** Horizontally extending editorial hairline divider triggered smoothly on scroll. */
export function ScrollDivider({ className = "", delayMs = 0 }: { className?: string; delayMs?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (prefersReducedMotion() || typeof IntersectionObserver === "undefined") {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- immediate visibility under reduced motion
      setVisible(true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisible(true);
          io.disconnect();
        }
      },
      { threshold: 0.08, rootMargin: "0px 0px -10px 0px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  return (
    <div
      ref={ref}
      aria-hidden="true"
      style={delayMs > 0 ? { transitionDelay: `${Math.min(delayMs, 260)}ms` } : undefined}
      className={`aw-divider-line h-px w-full bg-aw-border/80 ${visible ? "aw-visible" : ""} ${className}`}
    />
  );
}
