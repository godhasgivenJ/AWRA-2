"use client";
import { useEffect, useRef, useState } from "react";
import { useAwraTheme } from "./awra-root";

/**
 * High-legibility 5x7 pixel glyph matrix for crisp, easy-to-read ASCII-art lettering:
 * "AI WEBSITE RESEARCH ASSISTANT"
 * Narrowed 'I' (3 cols) and generous inter-letter spacing maximize instant readability.
 */
const GLYPHS_5X7: Record<string, readonly string[]> = {
  A: [
    "01110",
    "10001",
    "10001",
    "11111",
    "10001",
    "10001",
    "10001",
  ],
  B: [
    "11110",
    "10001",
    "10001",
    "11110",
    "10001",
    "10001",
    "11110",
  ],
  C: [
    "01111",
    "10000",
    "10000",
    "10000",
    "10000",
    "10000",
    "01111",
  ],
  E: [
    "11111",
    "10000",
    "10000",
    "11110",
    "10000",
    "10000",
    "11111",
  ],
  H: [
    "10001",
    "10001",
    "10001",
    "11111",
    "10001",
    "10001",
    "10001",
  ],
  I: [
    "111",
    "010",
    "010",
    "010",
    "010",
    "010",
    "111",
  ],
  N: [
    "10001",
    "11001",
    "10101",
    "10011",
    "10001",
    "10001",
    "10001",
  ],
  R: [
    "11110",
    "10001",
    "10001",
    "11110",
    "10100",
    "10010",
    "10001",
  ],
  S: [
    "01111",
    "10000",
    "10000",
    "01110",
    "00001",
    "00001",
    "11110",
  ],
  T: [
    "11111",
    "00100",
    "00100",
    "00100",
    "00100",
    "00100",
    "00100",
  ],
  W: [
    "10001",
    "10001",
    "10001",
    "10101",
    "10101",
    "11011",
    "10001",
  ],
  " ": [
    "000000",
    "000000",
    "000000",
    "000000",
    "000000",
    "000000",
    "000000",
  ],
};

const SCRAMBLE_CHARS = ".:+*#@";

type AsciiCell = {
  col: number;
  row: number;
  char: string;
  strong: boolean;
  seed: number;
};

function buildAsciiLines(widthPx: number): string[] {
  // Two balanced lines on desktop/tablet keep every 5x7 ASCII glyph large, crisp, and effortlessly legible;
  // three stacked lines on narrow mobile screens prevent crowding and horizontal overflow.
  if (widthPx >= 520) return ["AI WEBSITE", "RESEARCH ASSISTANT"];
  return ["AI WEBSITE", "RESEARCH", "ASSISTANT"];
}

function buildGrid(lines: string[]): { cells: AsciiCell[]; totalCols: number; totalRows: number } {
  const letterGap = lines.length === 2 ? 2.4 : 2.1;
  const rowGap = 3.6;

  const lineWidths = lines.map((line) => {
    let w = 0;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      const g = GLYPHS_5X7[ch] ?? GLYPHS_5X7[" "];
      w += g[0].length;
      if (i < line.length - 1 && ch !== " " && line[i + 1] !== " ") {
        w += letterGap;
      }
    }
    return w;
  });

  const totalCols = Math.max(1, Math.ceil(Math.max(...lineWidths)));
  const totalRows = lines.length * 7 + (lines.length - 1) * rowGap;
  const cells: AsciiCell[] = [];

  lines.forEach((line, li) => {
    const startCol = (totalCols - lineWidths[li]) / 2;
    const startRow = li * (7 + rowGap);
    let cursor = startCol;

    for (let ci = 0; ci < line.length; ci++) {
      const ch = line[ci];
      const glyph = GLYPHS_5X7[ch] ?? GLYPHS_5X7[" "];
      const gw = glyph[0].length;
      for (let r = 0; r < 7; r++) {
        for (let c = 0; c < gw; c++) {
          if (glyph[r][c] === "1") {
            const col = cursor + c;
            const row = startRow + r;
            // Uniform crisp '#' ASCII strokes across all 7 rows eliminate texture noise for instant legibility
            const isCore = r >= 1 && r <= 5;
            cells.push({
              col,
              row,
              char: "#",
              strong: isCore,
              seed: (Math.round(col) * 37 + r * 17 + ci * 13) % 97,
            });
          }
        }
      }
      cursor += gw;
      if (ci < line.length - 1 && ch !== " " && line[ci + 1] !== " ") {
        cursor += letterGap;
      }
    }
  });

  return { cells, totalCols, totalRows };
}

function AsciiSubtitleCanvas({ revealed, theme }: { revealed: boolean; theme: "dark" | "light" }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const hasAnimatedRef = useRef(false);
  const settledRef = useRef(false);

  useEffect(() => {
    const wrap = wrapRef.current;
    const canvas = canvasRef.current;
    if (!wrap || !canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    let rafId = 0;
    let resizeRafId = 0;
    let lastAvailW = 0;
    let grid = buildGrid(buildAsciiLines(wrap.clientWidth || 1200));
    let cellW = 9.2;
    let cellH = 12.5;
    let canvasW = 1200;
    let canvasH = 190;
    let offsetX = 0;

    const measure = () => {
      const availW = Math.max(280, Math.floor(wrap.clientWidth));
      lastAvailW = availW;
      const lines = buildAsciiLines(availW);
      grid = buildGrid(lines);
      cellW = Math.max(5.0, Math.min(9.8, (availW - 12) / grid.totalCols));
      cellH = Math.max(7.2, Math.round(cellW * 1.38));
      canvasW = availW;
      canvasH = Math.max(72, Math.ceil(grid.totalRows * cellH) + 14);
      offsetX = Math.max(0, (canvasW - grid.totalCols * cellW) / 2);

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(canvasW * dpr);
      canvas.height = Math.floor(canvasH * dpr);
      canvas.style.width = `${canvasW}px`;
      canvas.style.height = `${canvasH}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const draw = (progress: number) => {
      ctx.clearRect(0, 0, canvasW, canvasH);
      const isDark = theme === "dark";
      // High-contrast, clean solid cream (dark) / crisp deep graphite (light) for effortless readability
      const strongColor = isDark ? "rgba(248, 245, 237, 0.98)" : "rgba(24, 23, 19, 0.98)";
      const edgeColor = isDark ? "rgba(235, 230, 218, 0.94)" : "rgba(42, 41, 36, 0.94)";
      const accentColor = isDark ? "rgba(217, 106, 50, 0.96)" : "rgba(188, 87, 42, 0.96)";

      const resolvedFontFamily = getComputedStyle(wrap).fontFamily || 'ui-monospace, "SF Mono", Menlo, monospace';
      const fontSize = Math.max(8, Math.min(14.5, cellW * 1.46));
      ctx.font = `700 ${fontSize.toFixed(1)}px ${resolvedFontFamily}`;
      ctx.textBaseline = "top";
      ctx.textAlign = "center";

      const sweep = progress * 1.22;
      const decodeBand = 0.18;

      for (let i = 0; i < grid.cells.length; i++) {
        const cell = grid.cells[i];
        const colNorm = cell.col / Math.max(1, grid.totalCols - 1);
        const local = sweep - colNorm;
        if (local <= 0) continue;

        const x = offsetX + (cell.col + 0.5) * cellW;
        const y = 6 + cell.row * cellH;

        if (local < decodeBand && progress < 1) {
          const step = Math.floor((local / decodeBand) * 6 + cell.seed) % SCRAMBLE_CHARS.length;
          const ch = SCRAMBLE_CHARS[step];
          ctx.fillStyle = cell.strong ? accentColor : edgeColor;
          ctx.fillText(ch, x, y);
        } else {
          ctx.fillStyle = cell.strong ? strongColor : edgeColor;
          ctx.fillText(cell.char, x, y);
        }
      }
    };

    measure();

    if (reducedMotion || settledRef.current) {
      settledRef.current = true;
      draw(1);
    } else if (!revealed) {
      draw(0);
    } else if (!hasAnimatedRef.current) {
      hasAnimatedRef.current = true;
      const startMs = performance.now();
      const durationMs = 950;
      const step = (now: number) => {
        const p = Math.min(1, (now - startMs) / durationMs);
        const eased = 1 - Math.pow(1 - p, 2.2);
        draw(eased);
        if (p < 1) {
          rafId = requestAnimationFrame(step);
        } else {
          settledRef.current = true;
          draw(1);
          rafId = 0;
        }
      };
      rafId = requestAnimationFrame(step);
    } else {
      draw(1);
    }

    const ro =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => {
            const nextW = Math.max(280, Math.floor(wrap.clientWidth));
            if (nextW === lastAvailW) return;
            if (resizeRafId) cancelAnimationFrame(resizeRafId);
            resizeRafId = requestAnimationFrame(() => {
              resizeRafId = 0;
              measure();
              draw(settledRef.current || reducedMotion || revealed ? 1 : 0);
            });
          })
        : null;
    ro?.observe(wrap);

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      if (resizeRafId) cancelAnimationFrame(resizeRafId);
      ro?.disconnect();
    };
  }, [revealed, theme]);

  return (
    <div ref={wrapRef} className="mt-5 w-full overflow-hidden font-aw-mono sm:mt-7">
      <canvas
        ref={canvasRef}
        role="img"
        aria-label="AI Website Research Assistant"
        className="mx-auto block max-w-full select-none"
      />
      <span className="sr-only">AI Website Research Assistant</span>
    </div>
  );
}

/**
 * Architectural homepage footer featuring a full-width AWRA wordmark with upward clip-mask reveal
 * and a bold, crisp 5x7 ASCII-art "AI WEBSITE RESEARCH ASSISTANT" subtitle that decodes left-to-right and settles cleanly.
 */
export function EditorialFooter() {
  const { theme } = useAwraTheme();
  const footerRef = useRef<HTMLElement>(null);
  const [revealed, setRevealed] = useState(false);

  useEffect(() => {
    const el = footerRef.current;
    if (!el) return;
    if (
      (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false) ||
      typeof IntersectionObserver === "undefined"
    ) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- immediate visibility under reduced motion
      setRevealed(true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setRevealed(true);
          io.disconnect();
        }
      },
      { threshold: 0.12 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  return (
    <footer
      ref={footerRef}
      className="relative z-10 w-full border-t border-aw-border/75 pt-12 pb-14 sm:pt-16 sm:pb-20"
      style={{
        background:
          "linear-gradient(to bottom, color-mix(in srgb, var(--aw-bg) 78%, transparent), color-mix(in srgb, var(--aw-bg) 95%, transparent))",
      }}
    >
      <div className="mx-auto w-full max-w-[1360px] px-4 sm:px-8">
        {/* Oversized architectural AWRA wordmark (~90-95% width, zero horizontal overflow) */}
        <div className="aw-mask-wrap w-full overflow-hidden text-center">
          <div
            aria-hidden="true"
            className={`aw-mask-line select-none font-aw text-[clamp(76px,22.8vw,344px)] font-bold leading-[0.84] tracking-[-0.055em] text-aw-fg ${
              revealed ? "aw-visible" : ""
            }`}
          >
            AWRA
          </div>
        </div>

        {/* High-contrast 5x7 ASCII-art subtitle */}
        <AsciiSubtitleCanvas revealed={revealed} theme={theme} />

        {/* Restrained copyright / local-first caption */}
        <div className="mt-8 flex flex-wrap items-center justify-between gap-3 border-t border-aw-border/60 pt-5 text-[13px] text-aw-muted sm:mt-10">
          <span>AWRA · AI Website Research Assistant</span>
          <span className="font-aw-mono text-[12px]">Source-grounded research · Local-first reports</span>
        </div>
      </div>
    </footer>
  );
}
