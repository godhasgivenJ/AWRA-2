"use client";
import { useEffect, useRef } from "react";

export type ResearchActivity = {
  active: boolean;
  stageIndex: number; // 0..8 real pipeline stage progression
  stageLabel?: string;
  analysing?: boolean;
};

const CHARS = " .:-=+*#%@";
const CELL = 10;
const IDLE_FPS_INTERVAL = 1000 / 22; // calm ambient shimmer cadence
const INTERACTIVE_FPS_INTERVAL = 1000 / 48; // fluid cursor & ripple cadence
const CURSOR_RADIUS = 52; // precise circular influence radius (40–60px)
const TRAIL_DURATION_MS = 200; // concise trailing ripple duration (150–250ms)
const MAX_TRAIL_POINTS = 8;
const MAX_DISPLACEMENT_PX = 1.1;

type RGB = [number, number, number];
type Palette = {
  bg: RGB;
  fg: RGB;
  mid: RGB;
  dense: RGB;
  accent: RGB;
  isDark: boolean;
};

type TrailPoint = {
  x: number;
  y: number;
  bornMs: number;
  energy: number;
  dx: number;
  dy: number;
};

function hash(n: number): number {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
  return x - Math.floor(x);
}

/**
 * Draws a stationary layered mountain-conifer forest composition onto an offscreen canvas once per resize.
 */
function renderForestSource(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = Math.max(1, w);
  c.height = Math.max(1, h);
  const g = c.getContext("2d")!;

  // Atmospheric sky & valley mist clearing
  const sky = g.createLinearGradient(0, 0, 0, h);
  sky.addColorStop(0, "#4c4c4c");
  sky.addColorStop(0.35, "#c6c6c6");
  sky.addColorStop(0.51, "#efefef");
  sky.addColorStop(0.72, "#767676");
  sky.addColorStop(1, "#101010");
  g.fillStyle = sky;
  g.fillRect(0, 0, w, h);

  // Soft mist clearing near center
  const glow = g.createRadialGradient(w * 0.5, h * 0.43, h * 0.04, w * 0.5, h * 0.48, w * 0.54);
  glow.addColorStop(0, "rgba(255,255,255,0.84)");
  glow.addColorStop(0.55, "rgba(210,210,210,0.28)");
  glow.addColorStop(1, "rgba(40,40,40,0)");
  g.fillStyle = glow;
  g.fillRect(0, 0, w, h);

  // 3 layered distant mountain ridges
  const ridges: [number, number, number, string][] = [
    [0.41, 0.09, 1.7, "#8c8c8c"],
    [0.49, 0.08, 2.9, "#5c5c5c"],
    [0.57, 0.06, 4.3, "#383838"],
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

  // Tiered conifer silhouette helper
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

  // Mid-ground mist-shrouded conifer line
  const midCount = Math.max(18, Math.floor(w / 34));
  for (let i = 0; i < midCount; i++) {
    const frac = i / midCount;
    const cx = frac * w + (hash(i * 3.1) - 0.5) * 28;
    const valleyDip = 1 - 0.3 * Math.exp(-Math.pow((frac - 0.5) / 0.22, 2));
    const treeH = h * (0.16 + hash(i * 7.3) * 0.14) * valleyDip;
    const baseY = h * (0.67 + hash(i * 5.9) * 0.07);
    drawConifer(cx, baseY, treeH, treeH * 0.44, 44 + hash(i * 2.7) * 24, i * 11);
  }

  // Valley mist ribbon between mid-ground and foreground conifers
  const mist = g.createLinearGradient(0, h * 0.51, 0, h * 0.77);
  mist.addColorStop(0, "rgba(236,236,236,0)");
  mist.addColorStop(0.45, "rgba(236,236,236,0.4)");
  mist.addColorStop(1, "rgba(20,20,20,0)");
  g.fillStyle = mist;
  g.fillRect(0, h * 0.51, w, h * 0.26);

  // Tall foreground framing conifers
  const fgCount = Math.max(14, Math.floor(w / 50));
  for (let i = 0; i < fgCount; i++) {
    const frac = i / (fgCount - 1 || 1);
    const edgeBoost = 0.54 + 0.66 * Math.pow(Math.abs(frac - 0.5) * 2, 1.32);
    const cx = frac * w + (hash(i * 19.3) - 0.5) * 36;
    const treeH = h * (0.24 + hash(i * 13.7) * 0.21) * edgeBoost;
    const baseY = h * (0.94 + hash(i * 4.1) * 0.07);
    drawConifer(cx, baseY, treeH, treeH * 0.46, 10 + hash(i * 9.1) * 16, i * 29 + 7);
  }

  return c;
}

function parseRgbVar(raw: string, fallback: RGB): RGB {
  const parts = raw.split(",").map((s) => Number(s.trim()));
  return parts.length === 3 && parts.every((n) => Number.isFinite(n)) ? [parts[0], parts[1], parts[2]] : fallback;
}

function readThemePalette(explicitTheme?: "dark" | "light"): Palette {
  const root = document.querySelector(".awra") ?? document.documentElement;
  const themeAttr = explicitTheme ?? ((root.getAttribute("data-theme") as "dark" | "light" | null) ?? "dark");
  const isDark = themeAttr !== "light";
  const cs = getComputedStyle(root);
  const rawThemeMatches = (root.getAttribute("data-theme") ?? "dark") === themeAttr;

  const fallbackBg: RGB = isDark ? [20, 18, 11] : [247, 246, 240];
  const fallbackFg: RGB = isDark ? [226, 222, 209] : [100, 99, 90];
  const fallbackMid: RGB = isDark ? [170, 166, 154] : [146, 144, 134];
  const fallbackDense: RGB = isDark ? [242, 238, 226] : [64, 63, 57];
  const fallbackAccent: RGB = isDark ? [217, 106, 50] : [188, 87, 42];

  return {
    bg: rawThemeMatches ? parseRgbVar(cs.getPropertyValue("--aw-ascii-bg"), fallbackBg) : fallbackBg,
    fg: rawThemeMatches ? parseRgbVar(cs.getPropertyValue("--aw-ascii-fg"), fallbackFg) : fallbackFg,
    mid: rawThemeMatches ? parseRgbVar(cs.getPropertyValue("--aw-ascii-mid"), fallbackMid) : fallbackMid,
    dense: rawThemeMatches ? parseRgbVar(cs.getPropertyValue("--aw-ascii-dense"), fallbackDense) : fallbackDense,
    accent: rawThemeMatches ? parseRgbVar(cs.getPropertyValue("--aw-ascii-accent"), fallbackAccent) : fallbackAccent,
    isDark,
  };
}

type GridCache = {
  cols: number;
  rows: number;
  w: number;
  h: number;
  lum: Float32Array;
  phase: Float32Array;
  dustSeeds: { x: number; y: number; s: number; v: number }[];
  backdrop: HTMLCanvasElement;
};

function buildGridCache(w: number, h: number): GridCache {
  const cols = Math.max(1, Math.ceil(w / CELL));
  const rows = Math.max(1, Math.ceil(h / CELL));
  const src = renderForestSource(w, h);
  const sctx = src.getContext("2d")!;
  const img = sctx.getImageData(0, 0, w, h).data;

  // Balanced tonal contrast curve preserving mountain depth and conifer edges
  const cFactor = (259 * (68 + 255)) / (255 * (259 - 68));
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

  // Soft blurred tonal backdrop (bgBlur: 2)
  const backdrop = document.createElement("canvas");
  backdrop.width = Math.max(1, Math.floor(w * 0.25));
  backdrop.height = Math.max(1, Math.floor(h * 0.25));
  const bctx = backdrop.getContext("2d")!;
  bctx.filter = "blur(2px)";
  bctx.drawImage(src, 0, 0, backdrop.width, backdrop.height);

  // Subtle drifting film dust motes
  const dustSeeds = Array.from({ length: 16 }, (_, i) => ({
    x: hash(i * 17.3),
    y: hash(i * 43.9),
    s: 0.6 + hash(i * 71.1) * 1.1,
    v: 0.008 + hash(i * 23.7) * 0.014,
  }));

  return { cols, rows, w, h, lum, phase, dustSeeds, backdrop };
}

function lerpRgb(cur: RGB, tgt: RGB, amt: number) {
  cur[0] += (tgt[0] - cur[0]) * amt;
  cur[1] += (tgt[1] - cur[1]) * amt;
  cur[2] += (tgt[2] - cur[2]) * amt;
}

function mixChannel(a: number, b: number, t: number): number {
  return Math.round(a + (b - a) * t);
}

export function AsciiForest({ theme, activity }: { theme: "dark" | "light"; activity: ResearchActivity }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const activityRef = useRef<ResearchActivity>(activity);
  const targetPaletteRef = useRef<Palette>({
    bg: [20, 18, 11],
    fg: [214, 209, 194],
    mid: [152, 147, 136],
    dense: [232, 227, 214],
    accent: [217, 106, 50],
    isDark: true,
  });
  const currentPaletteRef = useRef<{ bg: RGB; fg: RGB; mid: RGB; dense: RGB; accent: RGB; darkMix: number }>({
    bg: [20, 18, 11],
    fg: [214, 209, 194],
    mid: [152, 147, 136],
    dense: [232, 227, 214],
    accent: [217, 106, 50],
    darkMix: 1,
  });
  const syncThemeRef = useRef<((nextTheme: "dark" | "light") => void) | null>(null);

  useEffect(() => {
    activityRef.current = activity;
  }, [activity]);

  useEffect(() => {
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
      document.documentElement.dataset.theme === "light" || document.documentElement.dataset.theme === "dark"
        ? document.documentElement.dataset.theme
        : theme;
    const initPal = readThemePalette(initialTheme);
    targetPaletteRef.current = initPal;
    currentPaletteRef.current = {
      bg: [...initPal.bg],
      fg: [...initPal.fg],
      mid: [...initPal.mid],
      dense: [...initPal.dense],
      accent: [...initPal.accent],
      darkMix: initPal.isDark ? 1 : 0,
    };

    const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    const lowPower = (navigator.hardwareConcurrency || 4) <= 1;
    const staticOnly = reducedMotion || lowPower;
    const finePointerMq = window.matchMedia?.("(hover: hover) and (pointer: fine)");
    let supportsFinePointer = finePointerMq ? finePointerMq.matches : true;

    // Mutable pointer & ASCII ripple state (zero React re-renders on mouse movement)
    const pointer = {
      inside: false,
      targetX: -9999,
      targetY: -9999,
      x: -9999,
      y: -9999,
      presence: 0,
      moveEnergy: 0,
      lastStampX: -9999,
      lastStampY: -9999,
      lastStampMs: 0,
      lastMoveMs: 0,
    };
    const trail: TrailPoint[] = [];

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
      const { cols, rows, w, h, lum, phase, dustSeeds, backdrop } = cache;
      const tgt = targetPaletteRef.current;
      const cur = currentPaletteRef.current;
      const lerp = snapPalette || staticOnly ? 1 : 0.3;
      lerpRgb(cur.bg, tgt.bg, lerp);
      lerpRgb(cur.fg, tgt.fg, lerp);
      lerpRgb(cur.mid, tgt.mid, lerp);
      lerpRgb(cur.dense, tgt.dense, lerp);
      lerpRgb(cur.accent, tgt.accent, lerp);
      cur.darkMix += ((tgt.isDark ? 1 : 0) - cur.darkMix) * lerp;

      const act = activityRef.current;
      const targetBoost = act.active ? (act.analysing ? 1.15 : 0.9) : 0;
      pulseSmoothed += (targetBoost - pulseSmoothed) * 0.09;

      // Update smoothed cursor presence, position, and expiring ripple trail
      const cursorEnabled = !staticOnly && supportsFinePointer;
      if (cursorEnabled) {
        if (pointer.inside) {
          if (pointer.x < -9000) {
            pointer.x = pointer.targetX;
            pointer.y = pointer.targetY;
          } else {
            pointer.x += (pointer.targetX - pointer.x) * 0.34;
            pointer.y += (pointer.targetY - pointer.y) * 0.34;
          }
          const idleMs = nowMs - pointer.lastMoveMs;
          // Softly settle from full moving presence to a crisp hover highlight when stationary
          const targetPresence = idleMs > 700 ? 0.72 : 1;
          pointer.presence += (targetPresence - pointer.presence) * 0.24;
        } else {
          pointer.presence *= 0.78;
          if (pointer.presence < 0.008) pointer.presence = 0;
        }
        pointer.moveEnergy *= 0.82;
        if (pointer.moveEnergy < 0.008) pointer.moveEnergy = 0;

        // Prune expired ripple stamps (> TRAIL_DURATION_MS)
        while (trail.length > 0 && nowMs - trail[0].bornMs > TRAIL_DURATION_MS) {
          trail.shift();
        }
      } else {
        pointer.presence = 0;
        pointer.moveEnergy = 0;
        if (trail.length > 0) trail.length = 0;
      }

      const hasCursorEffect = cursorEnabled && (pointer.presence > 0.01 || trail.length > 0);

      // Compute tight cell bounding box for cursor & active ripples so unaffected cells skip extra math
      let minAffectedCol = cols;
      let maxAffectedCol = -1;
      let minAffectedRow = rows;
      let maxAffectedRow = -1;
      const pad = CURSOR_RADIUS * 1.05;
      if (hasCursorEffect) {
        if (pointer.presence > 0.01) {
          minAffectedCol = Math.min(minAffectedCol, Math.max(0, Math.floor((pointer.x - pad) / CELL)));
          maxAffectedCol = Math.max(maxAffectedCol, Math.min(cols - 1, Math.ceil((pointer.x + pad) / CELL)));
          minAffectedRow = Math.min(minAffectedRow, Math.max(0, Math.floor((pointer.y - pad) / CELL)));
          maxAffectedRow = Math.max(maxAffectedRow, Math.min(rows - 1, Math.ceil((pointer.y + pad) / CELL)));
        }
        for (let k = 0; k < trail.length; k++) {
          const pt = trail[k];
          minAffectedCol = Math.min(minAffectedCol, Math.max(0, Math.floor((pt.x - pad) / CELL)));
          maxAffectedCol = Math.max(maxAffectedCol, Math.min(cols - 1, Math.ceil((pt.x + pad) / CELL)));
          minAffectedRow = Math.min(minAffectedRow, Math.max(0, Math.floor((pt.y - pad) / CELL)));
          maxAffectedRow = Math.max(maxAffectedRow, Math.min(rows - 1, Math.ceil((pt.y + pad) / CELL)));
        }
      }

      const t = nowMs * 0.001;
      const [br, bgc, bb] = cur.bg.map(Math.round);
      const [fr, fg, fb] = cur.fg.map(Math.round);
      const [mr, mg, mb] = cur.mid.map(Math.round);
      const [dr, dg, db] = cur.dense.map(Math.round);
      const [ar, ag, ab] = cur.accent.map(Math.round);

      const darkMix = cur.darkMix;
      const lightMix = 1 - darkMix;

      // Theme-aware interactive highlight target colors
      // Dark: crisp warm cream illumination + muted burnt-orange accents
      // Light: sharper deep graphite contrast + muted terracotta accents
      const hlR = mixChannel(34, 252, darkMix);
      const hlG = mixChannel(33, 248, darkMix);
      const hlB = mixChannel(29, 238, darkMix);

      // 1. Stationary theme-matched ground + subtle blurred silhouette wash
      ctx.fillStyle = `rgb(${br},${bgc},${bb})`;
      ctx.fillRect(0, 0, w, h);
      ctx.save();
      ctx.globalAlpha = darkMix * 0.11 + lightMix * 0.09;
      ctx.drawImage(backdrop, 0, 0, w, h);
      ctx.restore();

      // 2. Stationary monospace ASCII forest grid with ambient shimmer, active research pulse & cursor interaction
      ctx.font = `500 ${CELL}px var(--font-jetbrains-mono), ui-monospace, "SF Mono", Menlo, monospace`;
      ctx.textBaseline = "top";

      const shimmerAmp = (0.095 + pulseSmoothed * 0.075) * (darkMix * 1.0 + lightMix * 0.85);
      const speed = 1.25 + pulseSmoothed * 0.9;
      const pulseCenterY = 0.56 - ((act.stageIndex % 8) / 8) * 0.2;
      const focusCenter = 0.48;
      const halfFocus = 0.18;
      const feather = 0.2;

      for (let r = 0; r < rows; r++) {
        const y = r * CELL;
        const cellCy = y + CELL * 0.5;
        const ny = (r + 0.5) / rows;
        const dist = Math.abs(ny - focusCenter);
        const defocus = dist <= halfFocus ? 0 : Math.min(1, (dist - halfFocus) / feather);
        const rowInCursorBand = hasCursorEffect && r >= minAffectedRow && r <= maxAffectedRow;

        // Restrained stage-anchored shimmer pulse during active research
        const stageWave =
          pulseSmoothed > 0.02
            ? pulseSmoothed * 0.15 * Math.exp(-Math.pow((ny - pulseCenterY - Math.sin(t * 1.15) * 0.045) / 0.13, 2))
            : 0;

        for (let c = 0; c < cols; c++) {
          const i = r * cols + c;
          const rawLum = lum[i];

          // Theme-specific luminance mapping (NOT simple inversion):
          // - Dark mode emphasizes luminous misty clearing & canopy rims in crisp warm cream/gray
          // - Light mode emphasizes rich graphite conifer & mountain silhouettes against soft off-white mist
          const darkTone = Math.pow(rawLum, 0.86);
          const lightTone = Math.pow(1 - rawLum, 0.78) * 0.94 + 0.06;
          const mappedBase = darkTone * darkMix + lightTone * lightMix;

          const x = c * CELL;
          const cellCx = x + CELL * 0.5;

          // Interactive cursor circular influence & subtle trailing ASCII ripple
          let directInfluence = 0;
          let rippleInfluence = 0;
          let rippleRing = 0;
          let dispX = 0;
          let dispY = 0;

          if (rowInCursorBand && c >= minAffectedCol && c <= maxAffectedCol) {
            if (pointer.presence > 0.01) {
              const rx = cellCx - pointer.x;
              const ry = cellCy - pointer.y;
              const d = Math.hypot(rx, ry);
              if (d < CURSOR_RADIUS) {
                const norm = 1 - d / CURSOR_RADIUS;
                // Smooth radial falloff with a sharper, more noticeable focal core
                const smooth = norm * norm * (3 - 2 * norm);
                const falloff = smooth * (0.45 + 0.55 * norm);
                directInfluence = falloff * pointer.presence;
                if (d > 1 && pointer.moveEnergy > 0.02) {
                  const push = falloff * (1 - falloff) * 3.0 * pointer.moveEnergy * MAX_DISPLACEMENT_PX;
                  dispX += (rx / d) * push;
                  dispY += (ry / d) * push;
                }
              }
            }

            for (let k = 0; k < trail.length; k++) {
              const pt = trail[k];
              const age = (nowMs - pt.bornMs) / TRAIL_DURATION_MS;
              if (age < 0 || age >= 1) continue;
              const rx = cellCx - pt.x;
              const ry = cellCy - pt.y;
              const d = Math.hypot(rx, ry);
              const maxR = CURSOR_RADIUS * 0.96;
              if (d >= maxR) continue;

              // Snappy cubic ease-out fade
              const decay = (1 - age) * (1 - age) * (1 - 0.35 * age) * pt.energy;
              // Compact expanding ripple wavefront ring
              const ringRadius = 6 + age * (CURSOR_RADIUS * 0.76);
              const ringDelta = (d - ringRadius) / 11;
              const ring = Math.exp(-(ringDelta * ringDelta)) * decay;
              rippleRing += ring;

              // Tight trailing wake along the path
              const wakeRadius = CURSOR_RADIUS * 0.58;
              let wake = 0;
              if (d < wakeRadius) {
                const wn = 1 - d / wakeRadius;
                wake = wn * wn * (3 - 2 * wn) * decay * 0.44;
              }
              rippleInfluence += wake + ring * 0.42;

              if (d > 1 && ring > 0.05) {
                const nudge = ring * 0.65;
                dispX += ((rx / d) * 0.65 + pt.dx * 0.35) * nudge;
                dispY += ((ry / d) * 0.65 + pt.dy * 0.35) * nudge;
              }
            }

            if (rippleInfluence > 1) rippleInfluence = 1;
            if (rippleRing > 1) rippleRing = 1;
            // Clamp displacement to keep character motion subtle and tactile
            const dispMag = Math.hypot(dispX, dispY);
            if (dispMag > MAX_DISPLACEMENT_PX) {
              const scale = MAX_DISPLACEMENT_PX / dispMag;
              dispX *= scale;
              dispY *= scale;
            }
          }

          const cursorInfluence = Math.min(1, directInfluence + rippleInfluence * 0.62);
          if (mappedBase < 0.07 && cursorInfluence < 0.12) continue;

          const halftone = ((r + c) & 1) === 0 ? 0.022 : -0.022;
          const shimmer = Math.sin(t * speed + phase[i] + c * 0.085 - r * 0.05) * shimmerAmp;
          // Crisp density elevation & delicate phase shimmer inside the compact cursor field
          const cursorDensityBoost =
            cursorInfluence * (0.28 + 0.05 * Math.sin(t * 2.4 + phase[i])) + rippleRing * 0.14;
          const v = Math.max(0, Math.min(0.999, mappedBase + shimmer + halftone + stageWave + cursorDensityBoost));
          const charIdx = Math.floor(v * CHARS.length);
          if (charIdx <= 0) continue;

          const ch = CHARS[charIdx];
          const drawX = x + dispX;
          const drawY = y + dispY;
          const tiltAlpha = 1 - defocus * (0.42 * darkMix + 0.34 * lightMix);

          // Increased neutral cream/graphite ASCII definition (+~35% visibility) in both dark & light themes
          const darkAlpha = (0.16 + v * 0.36 + stageWave * 0.34) * tiltAlpha + cursorInfluence * 0.36 + rippleRing * 0.11;
          const lightAlpha = (0.28 + v * 0.54 + stageWave * 0.3) * tiltAlpha + cursorInfluence * 0.32 + rippleRing * 0.11;
          const maxAlpha = cursorInfluence > 0.05 ? (darkMix > 0.5 ? 0.96 : 0.98) : darkMix > 0.5 ? 0.68 : 0.82;
          const alpha = Math.min(maxAlpha, darkAlpha * darkMix + lightAlpha * lightMix);
          if (alpha < 0.03) continue;

          // Subtle muted burnt-orange fringe only on outer tilt-shift ridges during active shimmer/research
          if (defocus > 0.42 && charIdx >= 7 && ((c + r) & 7) === 0) {
            ctx.fillStyle = `rgba(${ar}, ${ag}, ${ab}, ${(alpha * 0.14 * defocus).toFixed(3)})`;
            ctx.fillText(ch, drawX - 0.8, drawY);
          }

          // Restrained burnt-orange pulse accent (muted in idle dark mode; gently awakened during active research)
          const accentThreshold = 0.965 - pulseSmoothed * 0.12;
          const isAccentGlint = charIdx >= 8 && Math.sin(t * 1.55 + phase[i] * 1.9) > accentThreshold;

          if (cursorInfluence > 0.035) {
            // Base tonal color for this cell before cursor highlight blending
            let baseR = mr;
            let baseG = mg;
            let baseB = mb;
            if (charIdx >= 7) {
              baseR = dr;
              baseG = dg;
              baseB = db;
            } else if (charIdx >= 4) {
              baseR = fr;
              baseG = fg;
              baseB = fb;
            }

            // Blend smoothly toward theme-aware highlight (bright warm cream in dark / deep graphite in light)
            const liftMix = Math.min(0.92, cursorInfluence * 0.9);
            let outR = mixChannel(baseR, hlR, liftMix);
            let outG = mixChannel(baseG, hlG, liftMix);
            let outB = mixChannel(baseB, hlB, liftMix);

            // Weave muted burnt-orange (dark) / terracotta (light) into the sharp focal core & ripple crest
            const grain = 0.5 + 0.5 * Math.sin(phase[i] * 1.7 + c * 0.35 - r * 0.25);
            const accentMix = Math.min(
              0.82,
              (directInfluence * 0.6 + rippleRing * 0.5) * (0.48 + grain * 0.52) +
                (isAccentGlint ? 0.35 : 0),
            );
            if (accentMix > 0.02) {
              outR = mixChannel(outR, ar, accentMix);
              outG = mixChannel(outG, ag, accentMix);
              outB = mixChannel(outB, ab, accentMix);
            }
            ctx.fillStyle = `rgba(${outR}, ${outG}, ${outB}, ${alpha.toFixed(3)})`;
          } else if (isAccentGlint) {
            const accentAlpha = Math.min(0.42, alpha * (0.85 + pulseSmoothed * 0.45));
            ctx.fillStyle = `rgba(${ar}, ${ag}, ${ab}, ${accentAlpha.toFixed(3)})`;
          } else if (charIdx >= 7) {
            // Dense silhouette characters (#%@): deep graphite #55544D in light mode, warm cream in dark mode
            ctx.fillStyle = `rgba(${dr}, ${dg}, ${db}, ${alpha.toFixed(3)})`;
          } else if (charIdx >= 4) {
            // Mid-tone ridge characters (=+*): primary #77766D in light mode, muted cream in dark mode
            ctx.fillStyle = `rgba(${fr}, ${fg}, ${fb}, ${alpha.toFixed(3)})`;
          } else {
            // Subtle atmospheric characters (.:-): secondary #A8A69C in light mode, warm graphite in dark mode
            ctx.fillStyle = `rgba(${mr}, ${mg}, ${mb}, ${(alpha * 0.85).toFixed(3)})`;
          }
          ctx.fillText(ch, drawX, drawY);
        }
      }

      // 3. Subtle drifting atmospheric dust motes (stationary frame, no scroll shift)
      ctx.fillStyle = `rgba(${fr}, ${fg}, ${fb}, ${(0.075 + pulseSmoothed * 0.04).toFixed(3)})`;
      for (let d = 0; d < dustSeeds.length; d++) {
        const mote = dustSeeds[d];
        const mx = ((mote.x + t * mote.v * 0.35) % 1) * w;
        const my = ((mote.y - t * mote.v * 0.2 + 10) % 1) * h;
        ctx.fillRect(mx, my, mote.s, mote.s);
      }

      // 4. Subtle localized center readability veil (preserves forest silhouette depth across viewport)
      const centerVeil = darkMix * 0.27 + lightMix * 0.16;
      const edgeVeil = darkMix * 0.15 + lightMix * 0.05;
      const vig = ctx.createRadialGradient(w * 0.5, h * 0.4, h * 0.07, w * 0.5, h * 0.48, Math.max(w, h) * 0.66);
      vig.addColorStop(0, `rgba(${br},${bgc},${bb},${centerVeil.toFixed(3)})`);
      vig.addColorStop(0.58, `rgba(${br},${bgc},${bb},${(centerVeil * 0.32).toFixed(3)})`);
      vig.addColorStop(1, `rgba(${br},${bgc},${bb},${edgeVeil.toFixed(3)})`);
      ctx.fillStyle = vig;
      ctx.fillRect(0, 0, w, h);
    };

    syncThemeRef.current = () => {
      if (staticOnly || document.hidden) {
        drawFrame(performance.now(), true);
      }
    };

    const onPointerMove = (ev: PointerEvent) => {
      if (staticOnly || !supportsFinePointer || ev.pointerType === "touch") return;
      const now = performance.now();
      const nx = ev.clientX;
      const ny = ev.clientY;
      const prevX = pointer.inside ? pointer.targetX : nx;
      const prevY = pointer.inside ? pointer.targetY : ny;
      const moveDx = nx - prevX;
      const moveDy = ny - prevY;
      const stepDist = Math.hypot(moveDx, moveDy);

      pointer.inside = true;
      pointer.targetX = nx;
      pointer.targetY = ny;
      pointer.lastMoveMs = now;
      if (stepDist > 0.5) {
        pointer.moveEnergy = Math.min(1, pointer.moveEnergy + Math.min(0.42, stepDist / 42));
      }

      // Emit a compact ASCII ripple stamp along the cursor path
      const stampDist = Math.hypot(nx - pointer.lastStampX, ny - pointer.lastStampY);
      if (stampDist >= 9 || (stepDist >= 3 && now - pointer.lastStampMs >= 20)) {
        const dirLen = Math.max(1, stepDist);
        trail.push({
          x: nx,
          y: ny,
          bornMs: now,
          energy: Math.min(1, 0.48 + Math.min(0.52, stepDist / 46)),
          dx: moveDx / dirLen,
          dy: moveDy / dirLen,
        });
        if (trail.length > MAX_TRAIL_POINTS) {
          trail.shift();
        }
        pointer.lastStampX = nx;
        pointer.lastStampY = ny;
        pointer.lastStampMs = now;
      }
    };

    const onPointerLeave = () => {
      pointer.inside = false;
    };

    const onFinePointerChange = (ev: MediaQueryListEvent) => {
      supportsFinePointer = ev.matches;
      if (!supportsFinePointer) {
        pointer.inside = false;
        pointer.presence = 0;
        pointer.moveEnergy = 0;
        trail.length = 0;
      }
    };

    resize();
    drawFrame(performance.now(), true);

    const loop = (now: number) => {
      if (staticOnly || document.hidden) {
        rafId = 0;
        return;
      }
      rafId = requestAnimationFrame(loop);
      const interactiveActive = pointer.presence > 0.01 || trail.length > 0;
      const interval = interactiveActive ? INTERACTIVE_FPS_INTERVAL : IDLE_FPS_INTERVAL;
      if (now - lastFrame < interval) return;
      lastFrame = now;
      drawFrame(now);
    };

    const startLoop = () => {
      if (staticOnly || document.hidden || rafId) return;
      lastFrame = 0;
      rafId = requestAnimationFrame(loop);
    };

    const stopLoop = () => {
      if (!rafId) return;
      cancelAnimationFrame(rafId);
      rafId = 0;
    };

    startLoop();

    const onResize = () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        resize();
        drawFrame(performance.now(), staticOnly);
      }, 150);
    };

    const onVisibility = () => {
      if (document.hidden) {
        stopLoop();
        pointer.inside = false;
        pointer.presence = 0;
        pointer.moveEnergy = 0;
        trail.length = 0;
      } else if (staticOnly) {
        drawFrame(performance.now(), true);
      } else {
        startLoop();
      }
    };

    window.addEventListener("resize", onResize);
    window.addEventListener("pointermove", onPointerMove, { passive: true });
    document.documentElement.addEventListener("pointerleave", onPointerLeave, { passive: true });
    window.addEventListener("blur", onPointerLeave, { passive: true });
    document.addEventListener("visibilitychange", onVisibility);
    finePointerMq?.addEventListener?.("change", onFinePointerChange);
    return () => {
      syncThemeRef.current = null;
      stopLoop();
      clearTimeout(resizeTimer);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("pointermove", onPointerMove);
      document.documentElement.removeEventListener("pointerleave", onPointerLeave);
      window.removeEventListener("blur", onPointerLeave);
      document.removeEventListener("visibilitychange", onVisibility);
      finePointerMq?.removeEventListener?.("change", onFinePointerChange);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- canvas mounts once; theme/activity/pointer update via refs

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      data-active={activity.active ? "true" : "false"}
      data-theme={theme}
      className="pointer-events-none fixed inset-0 z-0 h-full w-full select-none"
    />
  );
}
