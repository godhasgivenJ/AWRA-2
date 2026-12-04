"use client";
import { useEffect, useRef } from "react";

export type ResearchActivity = {
  active: boolean;
  stageIndex: number; // 0..8 real pipeline stage progression
  stageLabel?: string;
};

const CHARS = " .:-=+*#%@";
const CELL = 10;
const FPS_INTERVAL = 1000 / 24; // ~24 FPS cap

function hash(n: number): number {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
  return x - Math.floor(x);
}

/**
 * Draws a high-contrast mountain-pine forest scene onto an offscreen canvas once per resize.
 * Bright misty clearing around vertical center (50%) framed by layered mountain ridges and foreground conifers.
 */
function renderForestSource(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = Math.max(1, w);
  c.height = Math.max(1, h);
  const g = c.getContext("2d")!;

  // Atmospheric sky & central valley mist glow
  const sky = g.createLinearGradient(0, 0, 0, h);
  sky.addColorStop(0, "#4a4a4a");
  sky.addColorStop(0.36, "#c8c8c8");
  sky.addColorStop(0.52, "#f0f0f0");
  sky.addColorStop(0.72, "#7c7c7c");
  sky.addColorStop(1, "#121212");
  g.fillStyle = sky;
  g.fillRect(0, 0, w, h);

  // Soft sunbeam / mist clearing near center
  const glow = g.createRadialGradient(w * 0.5, h * 0.44, h * 0.04, w * 0.5, h * 0.48, w * 0.52);
  glow.addColorStop(0, "rgba(255,255,255,0.85)");
  glow.addColorStop(0.55, "rgba(210,210,210,0.28)");
  glow.addColorStop(1, "rgba(40,40,40,0)");
  g.fillStyle = glow;
  g.fillRect(0, 0, w, h);

  // 3 distant mountain & ridge layers
  const ridges: [number, number, number, string][] = [
    [0.42, 0.09, 1.7, "#8e8e8e"],
    [0.50, 0.08, 2.9, "#5e5e5e"],
    [0.58, 0.06, 4.3, "#3b3b3b"],
  ];
  for (const [baseY, amp, seed, fill] of ridges) {
    g.beginPath();
    g.moveTo(0, h);
    for (let x = 0; x <= w; x += 6) {
      const nx = x / w;
      const y =
        h * baseY -
        Math.sin(nx * 5.2 + seed) * h * amp -
        Math.cos(nx * 13.7 + seed * 2) * h * (amp * 0.42) -
        Math.sin(nx * 29.1 + seed * 3) * h * (amp * 0.16);
      g.lineTo(x, y);
    }
    g.lineTo(w, h);
    g.closePath();
    g.fillStyle = fill;
    g.fill();
  }

  // Helper: draw one layered conifer silhouette (tiers of pine boughs + trunk)
  const drawConifer = (cx: number, baseY: number, treeH: number, treeW: number, shade: number, seed: number) => {
    const lum = Math.round(shade);
    g.fillStyle = `rgb(${lum},${lum},${lum})`;
    const trunkW = Math.max(2, treeW * 0.09);
    g.fillRect(cx - trunkW * 0.5, baseY - treeH * 0.85, trunkW, treeH * 0.88);
    const tiers = 7;
    for (let t = 0; t < tiers; t++) {
      const frac = t / tiers;
      const topY = baseY - treeH + frac * treeH * 0.72;
      const botY = topY + treeH * (0.2 + frac * 0.11);
      const halfW = treeW * (0.16 + frac * 0.84) * 0.5 * (0.9 + hash(seed + t) * 0.22);
      g.beginPath();
      g.moveTo(cx, topY);
      g.lineTo(cx - halfW, botY);
      g.lineTo(cx - halfW * 0.35, botY - treeH * 0.03);
      g.lineTo(cx, botY + treeH * 0.015);
      g.lineTo(cx + halfW * 0.35, botY - treeH * 0.03);
      g.lineTo(cx + halfW, botY);
      g.closePath();
      g.fill();
    }
  };

  // Mid-ground mist-shrouded forest line (higher luminance contrast against mist)
  const midCount = Math.max(18, Math.floor(w / 34));
  for (let i = 0; i < midCount; i++) {
    const frac = i / midCount;
    const cx = frac * w + (hash(i * 3.1) - 0.5) * 28;
    const valleyDip = 1 - 0.32 * Math.exp(-Math.pow((frac - 0.5) / 0.22, 2)); // open clearing in center
    const treeH = h * (0.16 + hash(i * 7.3) * 0.14) * valleyDip;
    const baseY = h * (0.68 + hash(i * 5.9) * 0.07);
    drawConifer(cx, baseY, treeH, treeH * 0.44, 48 + hash(i * 2.7) * 26, i * 11);
  }

  // Valley mist band weaving between mid-ground and foreground trees
  const mist = g.createLinearGradient(0, h * 0.52, 0, h * 0.78);
  mist.addColorStop(0, "rgba(235,235,235,0)");
  mist.addColorStop(0.45, "rgba(235,235,235,0.42)");
  mist.addColorStop(1, "rgba(20,20,20,0)");
  g.fillStyle = mist;
  g.fillRect(0, h * 0.52, w, h * 0.26);

  // Foreground tall framing conifers (strong dark silhouettes framing left & right edges)
  const fgCount = Math.max(14, Math.floor(w / 52));
  for (let i = 0; i < fgCount; i++) {
    const frac = i / (fgCount - 1 || 1);
    const edgeBoost = 0.52 + 0.68 * Math.pow(Math.abs(frac - 0.5) * 2, 1.35);
    const cx = frac * w + (hash(i * 19.3) - 0.5) * 36;
    const treeH = h * (0.24 + hash(i * 13.7) * 0.22) * edgeBoost;
    const baseY = h * (0.94 + hash(i * 4.1) * 0.08);
    drawConifer(cx, baseY, treeH, treeH * 0.46, 10 + hash(i * 9.1) * 16, i * 29 + 7);
  }

  return c;
}

function parseRgbVar(raw: string, fallback: [number, number, number]): [number, number, number] {
  const parts = raw.split(",").map((s) => Number(s.trim()));
  return parts.length === 3 && parts.every((n) => Number.isFinite(n))
    ? [parts[0], parts[1], parts[2]]
    : fallback;
}

function readThemePalette(explicitTheme?: "dark" | "light"): {
  fg: [number, number, number];
  bg: [number, number, number];
  isDark: boolean;
} {
  const root = document.querySelector(".awra") ?? document.documentElement;
  const themeAttr = explicitTheme ?? ((root.getAttribute("data-theme") as "dark" | "light" | null) ?? "dark");
  const isDark = themeAttr !== "light";
  const cs = getComputedStyle(root);
  const rawThemeMatches = (root.getAttribute("data-theme") ?? "dark") === themeAttr;
  const defaultFg: [number, number, number] = isDark ? [218, 213, 198] : [66, 64, 56];
  const defaultBg: [number, number, number] = isDark ? [20, 18, 11] : [246, 245, 240];
  const fg = rawThemeMatches ? parseRgbVar(cs.getPropertyValue("--aw-ascii-fg"), defaultFg) : defaultFg;
  const bg = rawThemeMatches ? parseRgbVar(cs.getPropertyValue("--aw-ascii-bg"), defaultBg) : defaultBg;
  return { fg, bg, isDark };
}

type GridCache = {
  cols: number;
  rows: number;
  w: number;
  h: number;
  lum: Float32Array;
  phase: Float32Array;
  tiltDefocus: Float32Array;
  dustSeeds: { x: number; y: number; s: number; v: number }[];
  backdrop: HTMLCanvasElement;
};

function buildGridCache(w: number, h: number): GridCache {
  const cols = Math.max(1, Math.ceil(w / CELL));
  const rows = Math.max(1, Math.ceil(h / CELL));
  const src = renderForestSource(w, h);
  const sctx = src.getContext("2d")!;
  const img = sctx.getImageData(0, 0, w, h).data;

  // Contrast = 128 mapping (reference: contrast: 128, brightness: 0, grayscale: 100, invert: false)
  const cFactor = (259 * (64 + 255)) / (255 * (259 - 64)); // balanced 128-scale contrast curve
  const lum = new Float32Array(cols * rows);
  const phase = new Float32Array(cols * rows);

  for (let r = 0; r < rows; r++) {
    const y0 = r * CELL;
    const y1 = Math.min(h, y0 + CELL);
    for (let c = 0; c < cols; c++) {
      const x0 = c * CELL;
      const x1 = Math.min(w, x0 + CELL);
      let sum = 0;
      let count = 0;
      for (let y = y0; y < y1; y += 2) {
        for (let x = x0; x < x1; x += 2) {
          const idx = (y * w + x) * 4;
          sum += (0.299 * img[idx] + 0.587 * img[idx + 1] + 0.114 * img[idx + 2]) / 255;
          count++;
        }
      }
      const avg = count ? sum / count : 0;
      const contrasted = Math.max(0, Math.min(1, cFactor * (avg - 0.5) + 0.5));
      const i = r * cols + c;
      lum[i] = contrasted;
      phase[i] = hash(r * 97 + c * 31) * Math.PI * 2;
    }
  }

  // Tilt-shift vertical profile: tiltPosition=50%, tiltFocus=35%, tiltFeather=15%, blurAmount=30
  const tiltDefocus = new Float32Array(rows);
  const halfFocus = 0.35 * 0.5;
  const feather = 0.15;
  for (let r = 0; r < rows; r++) {
    const ny = (r + 0.5) / rows;
    const dist = Math.abs(ny - 0.5);
    if (dist <= halfFocus) tiltDefocus[r] = 0;
    else tiltDefocus[r] = Math.min(1, (dist - halfFocus) / feather);
  }

  // Soft blurred tonal backdrop (bgMode: blur, bgBlur: 2)
  const backdrop = document.createElement("canvas");
  backdrop.width = Math.max(1, Math.floor(w * 0.25));
  backdrop.height = Math.max(1, Math.floor(h * 0.25));
  const bctx = backdrop.getContext("2d")!;
  bctx.filter = "blur(2px)";
  bctx.drawImage(src, 0, 0, backdrop.width, backdrop.height);

  // Subtle filmDust motes (intensity: 20)
  const dustSeeds = Array.from({ length: 18 }, (_, i) => ({
    x: hash(i * 17.3),
    y: hash(i * 43.9),
    s: 0.6 + hash(i * 71.1) * 1.1,
    v: 0.008 + hash(i * 23.7) * 0.015,
  }));

  return { cols, rows, w, h, lum, phase, tiltDefocus, dustSeeds, backdrop };
}

export function AsciiForest({ theme, activity }: { theme: "dark" | "light"; activity: ResearchActivity }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const activityRef = useRef<ResearchActivity>(activity);
  const targetPaletteRef = useRef<{ fg: [number, number, number]; bg: [number, number, number]; isDark: boolean }>({
    fg: [218, 213, 198],
    bg: [20, 18, 11],
    isDark: true,
  });
  const currentPaletteRef = useRef<{ fg: [number, number, number]; bg: [number, number, number]; darkMix: number }>({
    fg: [218, 213, 198],
    bg: [20, 18, 11],
    darkMix: 1,
  });

  const syncThemeRef = useRef<((nextTheme: "dark" | "light") => void) | null>(null);

  useEffect(() => {
    activityRef.current = activity;
  }, [activity]);

  useEffect(() => {
    // Update target palette immediately and ensure static/reduced-motion mode redraws right away
    targetPaletteRef.current = readThemePalette(theme);
    const raf = requestAnimationFrame(() => {
      targetPaletteRef.current = readThemePalette(theme);
      syncThemeRef.current?.(theme);
    });
    return () => cancelAnimationFrame(raf);
  }, [theme]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) return;

    const initialTheme =
      (document.documentElement.dataset.theme === "light" || document.documentElement.dataset.theme === "dark"
        ? document.documentElement.dataset.theme
        : theme);
    targetPaletteRef.current = readThemePalette(initialTheme);
    currentPaletteRef.current = {
      fg: [...targetPaletteRef.current.fg],
      bg: [...targetPaletteRef.current.bg],
      darkMix: targetPaletteRef.current.isDark ? 1 : 0,
    };

    const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    const lowPower = (navigator.hardwareConcurrency || 4) <= 1;
    const staticOnly = reducedMotion || lowPower;

    let cache: GridCache | null = null;
    let dpr = 1;
    let rafId = 0;
    let resizeTimer: ReturnType<typeof setTimeout> | undefined;
    let lastFrame = 0;
    let pulseSmoothed = 0;

    const resize = () => {
      const w = window.innerWidth;
      const h = window.innerHeight;
      dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      canvas.width = Math.max(1, Math.floor(w * dpr));
      canvas.height = Math.max(1, Math.floor(h * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      cache = buildGridCache(w, h);
    };

    const drawFrame = (nowMs: number, snapPalette = false) => {
      if (!cache) return;
      const { cols, rows, w, h, lum, phase, tiltDefocus, dustSeeds, backdrop } = cache;
      const tgt = targetPaletteRef.current;
      const cur = currentPaletteRef.current;
      const lerp = snapPalette || staticOnly ? 1 : 0.28;
      for (let k = 0; k < 3; k++) {
        cur.fg[k] += (tgt.fg[k] - cur.fg[k]) * lerp;
        cur.bg[k] += (tgt.bg[k] - cur.bg[k]) * lerp;
      }
      cur.darkMix += ((tgt.isDark ? 1 : 0) - cur.darkMix) * lerp;

      const act = activityRef.current;
      const targetBoost = act.active ? 1 : 0;
      pulseSmoothed += (targetBoost - pulseSmoothed) * 0.08;

      const t = nowMs * 0.001;
      const [br, bgc, bb] = cur.bg.map(Math.round);
      const [fr, fg, fb] = cur.fg.map(Math.round);

      // 1. Base background + subtle blurred silhouette wash (bgOpacity ~90%)
      ctx.fillStyle = `rgb(${br},${bgc},${bb})`;
      ctx.fillRect(0, 0, w, h);
      ctx.save();
      ctx.globalAlpha = 0.06 + 0.025 * cur.darkMix;
      ctx.drawImage(backdrop, 0, 0, w, h);
      ctx.restore();

      // 2. Monospace ASCII forest grid + shimmer + tilt-shift + halftone + chromatic fringe
      ctx.font = `500 ${CELL}px ui-monospace, "SF Mono", Menlo, monospace`;
      ctx.textBaseline = "top";

      const baseOpacity = 0.24 * cur.darkMix + 0.17 * (1 - cur.darkMix);
      const shimmerAmp = 0.11 + pulseSmoothed * 0.08; // animIntensity: 60 + research boost
      const speed = 1.35 + pulseSmoothed * 0.95;
      const pulseCenterY = 0.58 - ((act.stageIndex % 8) / 8) * 0.22;

      for (let r = 0; r < rows; r++) {
        const defocus = tiltDefocus[r]; // 0 in sharp focus band, -> 1 in outer tilt-shift bands
        const y = r * CELL;
        const ny = r / rows;
        // Restrained horizontal research pulse wave anchored to real stage activity
        const stageWave =
          pulseSmoothed > 0.02
            ? pulseSmoothed * 0.16 * Math.exp(-Math.pow((ny - pulseCenterY - Math.sin(t * 1.1) * 0.05) / 0.13, 2))
            : 0;

        for (let c = 0; c < cols; c++) {
          const i = r * cols + c;
          const baseLum = lum[i];
          if (baseLum < 0.06) continue;

          // Halftone subtle screen modulation (intensity: 20)
          const halftone = ((r + c) & 1) === 0 ? 0.025 : -0.025;
          const shimmer = Math.sin(t * speed + phase[i] + c * 0.09 - r * 0.05) * shimmerAmp;
          const v = Math.max(0, Math.min(0.999, baseLum + shimmer + halftone + stageWave));
          const charIdx = Math.floor(v * CHARS.length);
          if (charIdx <= 0) continue;

          const ch = CHARS[charIdx];
          const x = c * CELL;
          // Tilt-shift attenuates contrast/alpha smoothly outside focus band to keep UI crisp
          const tiltAlpha = 1 - defocus * 0.48;
          const alpha = Math.min(0.55, (0.12 + v * baseOpacity + stageWave * 0.35) * tiltAlpha);
          if (alpha < 0.025) continue;

          // Subtle chromatic fringe in outer tilt-shift zone on bright shimmer peaks (chromatic: intensity 20)
          if (defocus > 0.35 && charIdx >= 6 && ((c + r) & 3) === 0) {
            ctx.fillStyle = `rgba(245, 78, 0, ${(alpha * 0.22 * defocus).toFixed(3)})`;
            ctx.fillText(ch, x - 0.9, y);
          }

          // Subtle orange ember glint on high-shimmer canopy/ridge crests (accentuates active research)
          const isAccentGlint =
            charIdx >= 8 && Math.sin(t * 1.7 + phase[i] * 1.9) > (0.93 - pulseSmoothed * 0.12);
          if (isAccentGlint) {
            ctx.fillStyle = `rgba(245, 78, 0, ${Math.min(0.58, alpha * (1.25 + pulseSmoothed * 0.45)).toFixed(3)})`;
          } else {
            ctx.fillStyle = `rgba(${fr}, ${fg}, ${fb}, ${alpha.toFixed(3)})`;
          }
          ctx.fillText(ch, x, y);
        }
      }

      // 3. Subtle drifting film dust (filmDust: intensity 20)
      ctx.fillStyle = `rgba(${fr}, ${fg}, ${fb}, ${(0.07 + pulseSmoothed * 0.04).toFixed(3)})`;
      for (let d = 0; d < dustSeeds.length; d++) {
        const mote = dustSeeds[d];
        const mx = ((mote.x + t * mote.v * 0.35) % 1) * w;
        const my = ((mote.y - t * mote.v * 0.2 + 10) % 1) * h;
        ctx.fillRect(mx, my, mote.s, mote.s);
      }

      // 4. Center readability vignette so research composer & workspace remain effortlessly legible
      const vig = ctx.createRadialGradient(w * 0.5, h * 0.42, h * 0.08, w * 0.5, h * 0.5, Math.max(w, h) * 0.68);
      vig.addColorStop(0, `rgba(${br},${bgc},${bb},0.46)`);
      vig.addColorStop(0.65, `rgba(${br},${bgc},${bb},0.16)`);
      vig.addColorStop(1, `rgba(${br},${bgc},${bb},0.32)`);
      ctx.fillStyle = vig;
      ctx.fillRect(0, 0, w, h);
    };

    syncThemeRef.current = () => {
      if (staticOnly || document.hidden) {
        drawFrame(performance.now(), true);
      }
    };

    resize();
    drawFrame(performance.now(), true);

    const loop = (now: number) => {
      if (staticOnly) return;
      rafId = requestAnimationFrame(loop);
      if (document.hidden) return;
      if (now - lastFrame < FPS_INTERVAL) return;
      lastFrame = now;
      drawFrame(now);
    };

    if (!staticOnly) {
      rafId = requestAnimationFrame(loop);
    }

    const onResize = () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        resize();
        drawFrame(performance.now(), staticOnly);
      }, 150);
    };

    const onVisibility = () => {
      if (!document.hidden && staticOnly) drawFrame(performance.now(), true);
    };

    window.addEventListener("resize", onResize);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      syncThemeRef.current = null;
      cancelAnimationFrame(rafId);
      clearTimeout(resizeTimer);
      window.removeEventListener("resize", onResize);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- canvas loop mounts once; theme/activity sync via refs

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      data-active={activity.active ? "true" : "false"}
      className="pointer-events-none fixed inset-0 z-0 h-full w-full select-none"
    />
  );
}
