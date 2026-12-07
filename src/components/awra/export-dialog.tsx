"use client";
import {
  AlertTriangle, Check, Copy, Download, Eye, FileCode2, FileSpreadsheet,
  FileText, Globe, Loader2, RefreshCw, Upload, X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { resolveReportAppearance, TEMPLATES, type DocData, type DocStyle, type TemplateId } from "@/lib/awra/doc";
import {
  buildExportFilename, defaultExportOptions, exportHtml, exportJson, exportMarkdown,
  safeLogoDataUrl, visibleSections, type ExportOptions,
} from "@/lib/awra/export";
import { REPORT_APPEARANCE_CONTROLS } from "@/lib/awra/settings";

type Props = {
  d: DocData;
  style: DocStyle;
  initialOpts?: Partial<ExportOptions>;
  onOptsChange?: (opts: ExportOptions) => void;
  onClose: () => void;
};

const FORMATS: [ExportOptions["format"], string, string, "pdf" | "md" | "html" | "json", typeof FileText][] = [
  ["pdf", "PDF Document", "Publication A4 layout", "pdf", FileText],
  ["markdown", "Markdown", "Clean .md prose & tables", "md", FileSpreadsheet],
  ["html", "Standalone HTML", "Self-contained web file", "html", Globe],
  ["json", "AWRA JSON", "Full local backup bundle", "json", FileCode2],
];

const ACCENT_PRESETS = ["#1d4ed8", "#d96a32", "#bc572a", "#0f766e", "#7f1d1d", "#18181b"];

function triggerDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export function ExportDialog({ d, style, initialOpts, onOptsChange, onClose }: Props) {
  const [opts, setOpts] = useState<ExportOptions>(() => {
    const app = resolveReportAppearance(style);
    return {
      ...defaultExportOptions(style),
      ...initialOpts,
      template: initialOpts?.template ?? style.template,
      accent: initialOpts?.accent ?? style.accent,
      includeSummary: initialOpts?.includeSummary ?? style.showSummary,
      includeToc: initialOpts?.includeToc ?? style.showToc,
      includeSources: initialOpts?.includeSources ?? style.showSources,
      includeMissingInformation: initialOpts?.includeMissingInformation ?? app.includeMissingInformation,
      includeConflictingInformation: initialOpts?.includeConflictingInformation ?? app.includeConflictingInformation,
      includeResearchLimitations: initialOpts?.includeResearchLimitations ?? app.includeResearchLimitations,
      includeMethodology: initialOpts?.includeMethodology ?? app.includeMethodology,
      includeAiDiagnostics: initialOpts?.includeAiDiagnostics ?? app.includeAiDiagnostics,
    };
  });
  const [busy, setBusy] = useState<"preview" | "download" | null>(null);
  const [err, setErr] = useState("");
  const [copied, setCopied] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewStale, setPreviewStale] = useState(false);
  const cancelRef = useRef(false);
  const inFlight = useRef(false);

  const update = (patch: Partial<ExportOptions>) => {
    setOpts((prev) => {
      const next = { ...prev, ...patch };
      onOptsChange?.(next);
      return next;
    });
    if (previewUrl) setPreviewStale(true);
  };

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  const effectiveStyle: DocStyle = {
    ...style,
    template: opts.template,
    accent: opts.accent,
    showSummary: opts.includeSummary,
    showToc: opts.includeToc,
    showSources: opts.includeSources,
    showMissing: opts.includeMissingInformation,
    showConflicts: opts.includeConflictingInformation,
    showLimitations: opts.includeResearchLimitations,
    showMethodology: opts.includeMethodology,
    showDiagnostics: opts.includeAiDiagnostics,
  };

  async function buildPdf(targetOpts = opts): Promise<Blob | null> {
    if (inFlight.current) return null;
    inFlight.current = true;
    cancelRef.current = false;
    setErr("");
    try {
      const eff: DocStyle = {
        ...style,
        template: targetOpts.template,
        accent: targetOpts.accent,
        showSummary: targetOpts.includeSummary,
        showToc: targetOpts.includeToc,
        showSources: targetOpts.includeSources,
        showMissing: targetOpts.includeMissingInformation,
        showConflicts: targetOpts.includeConflictingInformation,
        showLimitations: targetOpts.includeResearchLimitations,
        showMethodology: targetOpts.includeMethodology,
        showDiagnostics: targetOpts.includeAiDiagnostics,
      };
      const { generatePdfBlob } = await import("@/lib/awra/pdf-document");
      const blob = await generatePdfBlob(d, eff, targetOpts);
      if (cancelRef.current) return null;
      return blob;
    } catch (e) {
      if (!cancelRef.current) setErr(e instanceof Error ? e.message : "PDF generation failed.");
      return null;
    } finally {
      inFlight.current = false;
      setBusy(null);
    }
  }

  async function onPreviewPdf() {
    if (busy) return;
    setBusy("preview");
    const blob = await buildPdf();
    if (!blob) return;
    setPreviewStale(false);
    setPreviewUrl((old) => {
      if (old) URL.revokeObjectURL(old);
      return URL.createObjectURL(blob);
    });
  }

  async function onDownload() {
    if (busy || inFlight.current) return;
    setErr("");
    const title = opts.customTitle || d.report.title;
    const date = d.report.researchDate;
    if (opts.format === "pdf") {
      setBusy("download");
      const blob = await buildPdf();
      if (blob) triggerDownload(blob, buildExportFilename(title, date, "pdf"));
      return;
    }
    try {
      if (opts.format === "markdown") {
        const md = exportMarkdown(d, effectiveStyle, opts);
        triggerDownload(new Blob([md], { type: "text/markdown;charset=utf-8" }), buildExportFilename(title, date, "md"));
      } else if (opts.format === "html") {
        const html = exportHtml(d, effectiveStyle, opts);
        triggerDownload(new Blob([html], { type: "text/html;charset=utf-8" }), buildExportFilename(title, date, "html"));
      } else {
        const json = exportJson(d, effectiveStyle, opts);
        triggerDownload(new Blob([json], { type: "application/json;charset=utf-8" }), buildExportFilename(title, date, "json"));
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Export failed.");
    }
  }

  function onLogoUpload(file?: File) {
    if (!file) return;
    if (!/^image\/(png|jpeg|webp)$/.test(file.type)) {
      setErr("Logo must be a PNG, JPEG, or WebP image (SVG is disallowed for security).");
      return;
    }
    if (file.size > 200 * 1024) {
      setErr("Logo file must be 200 KB or smaller.");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const val = safeLogoDataUrl(String(reader.result ?? ""));
      if (!val) setErr("Could not read logo image safely.");
      else {
        setErr("");
        update({ logoDataUrl: val });
      }
    };
    reader.readAsDataURL(file);
  }

  const filenamePreview = buildExportFilename(
    opts.customTitle || d.report.title,
    d.report.researchDate,
    FORMATS.find((f) => f[0] === opts.format)?.[3] ?? "pdf",
  );
  const secsCount = visibleSections(d).length;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-3 backdrop-blur-xs sm:p-5"
      onClick={() => {
        cancelRef.current = true;
        onClose();
      }}
    >
      <div
        role="dialog"
        aria-label="Export report"
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[92vh] w-full max-w-[1160px] flex-col overflow-hidden rounded-xl border bg-aw-surface text-[14px] text-aw-fg shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b px-5 py-3.5">
          <div className="flex flex-wrap items-center gap-2.5">
            <Download size={19} className="text-aw-accent" />
            <h2 className="text-[18px] font-medium">Export Research Report</h2>
            <span className="font-aw-mono text-[12px] text-aw-muted">
              · Local generation from current/edited report · 0 API calls
            </span>
          </div>
          <button
            type="button"
            onClick={() => {
              cancelRef.current = true;
              onClose();
            }}
            aria-label="Close export dialog"
            className="flex h-9 w-9 items-center justify-center rounded-md text-aw-muted hover:bg-aw-elevated hover:text-aw-fg"
          >
            <X size={19} />
          </button>
        </div>

        {/* Wide Two-Column Body: Controls (Left) + Wide Live Preview (Right) */}
        <div className="grid min-h-0 flex-1 overflow-y-auto lg:grid-cols-[440px_1fr]">
          {/* Left Configuration Column */}
          <div className="space-y-5 border-b p-5 lg:overflow-y-auto lg:border-b-0 lg:border-r">
            {/* Format Selection */}
            <div>
              <p className="mb-2 text-[13px] font-medium uppercase tracking-wider text-aw-muted">Export Format</p>
              <div className="grid grid-cols-2 gap-2">
                {FORMATS.map(([id, label, sub, , Icon]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => update({ format: id })}
                    aria-pressed={opts.format === id}
                    className={`flex items-start gap-2.5 rounded-lg border p-3 text-left transition-colors ${
                      opts.format === id
                        ? "border-aw-accent bg-aw-elevated text-aw-fg shadow-xs"
                        : "bg-aw-bg/45 text-aw-muted hover:bg-aw-elevated/60 hover:text-aw-fg"
                    }`}
                  >
                    <Icon size={18} className={`mt-0.5 shrink-0 ${opts.format === id ? "text-aw-accent" : ""}`} />
                    <span className="min-w-0">
                      <span className="block text-[14px] font-medium text-aw-fg">{label}</span>
                      <span className="block truncate text-[12px] text-aw-muted">{sub}</span>
                    </span>
                  </button>
                ))}
              </div>
            </div>

            {/* Document Template */}
            <div>
              <p className="mb-2 text-[13px] font-medium uppercase tracking-wider text-aw-muted">Document Template</p>
              <div className="grid grid-cols-3 gap-2">
                {(Object.keys(TEMPLATES) as TemplateId[]).map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => update({ template: t, accent: TEMPLATES[t].accent })}
                    aria-pressed={opts.template === t}
                    className={`rounded-lg border px-3 py-2 text-left transition-colors ${
                      opts.template === t
                        ? "border-aw-accent bg-aw-elevated font-medium text-aw-fg"
                        : "bg-aw-bg/45 text-aw-muted hover:bg-aw-elevated/60 hover:text-aw-fg"
                    }`}
                  >
                    <span
                      className="block text-[14px] font-semibold"
                      style={{
                        fontFamily:
                          t === "academic" || t === "editorial"
                            ? "Georgia, serif"
                            : t === "technology"
                              ? "ui-monospace, monospace"
                              : undefined,
                        color: TEMPLATES[t].accent,
                      }}
                    >
                      Aa
                    </span>
                    <span className="text-[13px]">{TEMPLATES[t].label}</span>
                  </button>
                ))}
              </div>
            </div>

            {/* Accent Color */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="text-[14px] text-aw-muted">Accent color</span>
              <div className="flex items-center gap-1.5">
                {ACCENT_PRESETS.map((hex) => (
                  <button
                    key={hex}
                    type="button"
                    onClick={() => update({ accent: hex })}
                    aria-label={`Select accent ${hex}`}
                    className={`h-6 w-6 rounded-full border ${opts.accent.toLowerCase() === hex ? "ring-2 ring-aw-fg ring-offset-1 ring-offset-aw-surface" : ""}`}
                    style={{ backgroundColor: hex }}
                  />
                ))}
                <input
                  type="color"
                  value={opts.accent}
                  onChange={(e) => update({ accent: e.target.value })}
                  aria-label="Custom accent color"
                  className="ml-1 h-7 w-9 cursor-pointer rounded border bg-transparent"
                />
              </div>
            </div>

            {/* Title & Custom Organization Branding */}
            <div className="space-y-3 border-t pt-4">
              <p className="text-[13px] font-medium uppercase tracking-wider text-aw-muted">Title & Branding</p>
              <label className="block">
                <span className="text-[13px] text-aw-muted">Report title</span>
                <input
                  value={opts.customTitle}
                  onChange={(e) => update({ customTitle: e.target.value })}
                  placeholder={d.report.title}
                  maxLength={200}
                  className="mt-1 h-9 w-full rounded-md border bg-aw-bg px-3 text-[14px] text-aw-fg outline-none focus:border-aw-muted"
                />
              </label>
              <label className="block">
                <span className="text-[13px] text-aw-muted">Custom organization name (optional)</span>
                <input
                  value={opts.orgName}
                  onChange={(e) => update({ orgName: e.target.value })}
                  placeholder="e.g. Strategy & Research Group"
                  maxLength={100}
                  className="mt-1 h-9 w-full rounded-md border bg-aw-bg px-3 text-[14px] text-aw-fg outline-none focus:border-aw-muted"
                />
              </label>
              <div>
                <span className="block text-[13px] text-aw-muted">Organization logo (PNG/JPEG/WebP, ≤200 KB, local only)</span>
                <div className="mt-1.5 flex items-center gap-2.5">
                  <label className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-md border bg-aw-bg px-3 text-[13px] hover:bg-aw-elevated">
                    <Upload size={15} />
                    <span>{opts.logoDataUrl ? "Replace logo" : "Upload logo"}</span>
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      onChange={(e) => onLogoUpload(e.target.files?.[0])}
                      className="hidden"
                    />
                  </label>
                  {opts.logoDataUrl && (
                    <>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={opts.logoDataUrl}
                        alt="Uploaded logo preview"
                        className="h-8 max-w-24 rounded border bg-white object-contain px-1.5"
                      />
                      <button
                        type="button"
                        onClick={() => update({ logoDataUrl: "" })}
                        className="text-[13px] text-aw-muted underline hover:text-aw-fg"
                      >
                        Remove
                      </button>
                    </>
                  )}
                </div>
              </div>
            </div>

            {/* Included Sections & PDF Options */}
            <div className="space-y-2 border-t pt-4">
              <p className="text-[13px] font-medium uppercase tracking-wider text-aw-muted">Included Sections & Options</p>
              {(
                [
                  ["includeSummary", "Executive summary"],
                  ["includeToc", "Table of contents"],
                  ["includeSources", "Source appendix & clickable URLs"],
                  ["includePageNumbers", "Page numbers (PDF)"],
                  ["includeBranding", "AWRA branding"],
                  ["includeExcerpts", "Supporting source excerpts"],
                ] as const
              ).map(([key, label]) => (
                <label key={key} className="flex items-center justify-between py-0.5 text-[14px]">
                  <span>{label}</span>
                  <input
                    type="checkbox"
                    checked={opts[key]}
                    onChange={(e) => update({ [key]: e.target.checked })}
                    className="h-4 w-4 accent-aw-accent"
                  />
                </label>
              ))}
              <div className="space-y-2 border-t border-aw-border/60 pt-3">
                <p className="text-[12.5px] font-medium text-aw-muted">Report appearance</p>
                {REPORT_APPEARANCE_CONTROLS.map((ctrl) => (
                  <label key={ctrl.key} className="flex items-center justify-between py-0.5 text-[14px]">
                    <span>{ctrl.label}</span>
                    <input
                      type="checkbox"
                      checked={opts[ctrl.key]}
                      onChange={(e) => update({ [ctrl.key]: e.target.checked })}
                      className="h-4 w-4 accent-aw-accent"
                    />
                  </label>
                ))}
              </div>
              {!opts.includeSources && (
                <p
                  role="alert"
                  className="flex items-start gap-2 rounded-md border border-amber-600/50 bg-amber-500/10 p-2.5 text-[13px] text-aw-fg"
                >
                  <AlertTriangle size={16} className="mt-0.5 shrink-0 text-aw-accent" />
                  <span>Disabling the source appendix omits the reference list; inline citations link directly to external URLs instead.</span>
                </p>
              )}
            </div>

            {err && (
              <p role="alert" className="rounded-md border border-aw-accent/60 bg-aw-bg p-3 text-[13px] text-aw-accent">
                {err}
              </p>
            )}
          </div>

          {/* Right Wide Preview Workspace */}
          <div className="flex min-h-[420px] flex-col bg-aw-bg/65 p-5">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="truncate font-aw-mono text-[13px] text-aw-fg">{filenamePreview}</p>
                <p className="text-[12px] text-aw-muted">
                  {TEMPLATES[opts.template].label} template · {secsCount} visible section{secsCount === 1 ? "" : "s"} · {d.report.sources.length} sources ·{" "}
                  {style.citation === "full" ? "Fully cited" : style.citation === "key" ? "Key claims cited" : "Source list only"}
                </p>
              </div>
              {opts.format === "pdf" && (
                <button
                  type="button"
                  disabled={!!busy}
                  onClick={() => void onPreviewPdf()}
                  className="inline-flex h-9 items-center gap-1.5 rounded-md border bg-aw-surface px-3.5 text-[13px] font-medium text-aw-fg transition-colors hover:bg-aw-elevated disabled:opacity-45"
                >
                  {busy === "preview" ? (
                    <Loader2 size={15} className="animate-spin text-aw-accent" />
                  ) : previewUrl ? (
                    <RefreshCw size={15} className={previewStale ? "text-aw-accent" : ""} />
                  ) : (
                    <Eye size={15} className="text-aw-accent" />
                  )}
                  <span>
                    {busy === "preview"
                      ? "Rendering A4 Preview…"
                      : previewUrl
                        ? previewStale
                          ? "Refresh PDF Preview"
                          : "Re-render Preview"
                        : "Preview PDF"}
                  </span>
                </button>
              )}
            </div>

            {opts.format === "pdf" ? (
              previewUrl ? (
                <div className="relative flex min-h-[480px] flex-1 flex-col overflow-hidden rounded-lg border bg-white shadow-inner">
                  {previewStale && (
                    <div className="flex items-center justify-between bg-amber-50 px-3 py-1.5 text-[12px] text-amber-950 border-b border-amber-200">
                      <span>Options changed since last preview render.</span>
                      <button type="button" onClick={() => void onPreviewPdf()} className="font-semibold underline">
                        Refresh preview
                      </button>
                    </div>
                  )}
                  <iframe src={previewUrl} title="Generated PDF preview" className="h-full min-h-[480px] w-full flex-1 bg-white" />
                </div>
              ) : (
                <div className="flex flex-1 flex-col items-center justify-center rounded-lg border border-dashed bg-aw-surface/60 p-8 text-center">
                  <FileText size={36} className="mb-3 text-aw-accent" />
                  <p className="text-[16px] font-medium text-aw-fg">A4 Publication PDF Ready</p>
                  <p className="mt-1.5 max-w-md text-[14px] text-aw-muted">
                    Uses your latest edited report content, clean typography, clickable citations, and external source links — with no UI chrome or background graphics.
                  </p>
                  <button
                    type="button"
                    disabled={!!busy}
                    onClick={() => void onPreviewPdf()}
                    className="mt-5 inline-flex h-10 items-center gap-2 rounded-md border bg-aw-bg px-4 text-[14px] font-medium text-aw-fg hover:bg-aw-elevated disabled:opacity-45"
                  >
                    {busy === "preview" ? <Loader2 size={16} className="animate-spin text-aw-accent" /> : <Eye size={16} className="text-aw-accent" />}
                    <span>{busy === "preview" ? "Rendering PDF…" : "Preview PDF"}</span>
                  </button>
                </div>
              )
            ) : (
              <div className="flex min-h-[460px] flex-1 flex-col overflow-hidden rounded-lg border bg-aw-surface/85">
                <div className="border-b px-3.5 py-2 font-aw-mono text-[12px] text-aw-muted">
                  Live {opts.format.toUpperCase()} output preview (first 2,400 chars)
                </div>
                <pre className="min-h-0 flex-1 overflow-auto p-4 font-aw-mono text-[12px] leading-relaxed text-aw-fg/90 whitespace-pre-wrap">
                  {(opts.format === "markdown"
                    ? exportMarkdown(d, effectiveStyle, opts)
                    : opts.format === "html"
                      ? exportHtml(d, effectiveStyle, opts)
                      : exportJson(d, effectiveStyle, opts)
                  ).slice(0, 2400)}
                </pre>
              </div>
            )}
          </div>
        </div>

        {/* Footer Actions */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t px-5 py-3.5">
          <button
            type="button"
            onClick={() => {
              navigator.clipboard?.writeText(exportMarkdown(d, effectiveStyle, opts));
              setCopied(true);
              setTimeout(() => setCopied(false), 1200);
            }}
            className="inline-flex h-10 items-center gap-2 rounded-md border bg-aw-bg px-3.5 text-[14px] font-medium hover:bg-aw-elevated"
          >
            {copied ? <Check size={16} className="text-aw-accent" /> : <Copy size={16} />}
            <span>{copied ? "Copied Markdown" : "Copy Markdown"}</span>
          </button>

          <div className="flex flex-wrap items-center gap-2.5">
            {busy && (
              <button
                type="button"
                onClick={() => {
                  cancelRef.current = true;
                  setBusy(null);
                }}
                className="h-10 rounded-md border px-3.5 text-[14px] text-aw-muted hover:bg-aw-elevated hover:text-aw-fg"
              >
                Cancel
              </button>
            )}
            <button
              type="button"
              disabled={!!busy}
              onClick={() => void onDownload()}
              className="inline-flex h-10 items-center gap-2 rounded-md bg-aw-accent px-5 text-[15px] font-semibold text-white shadow-sm hover:brightness-110 disabled:opacity-45"
            >
              {busy === "download" ? <Loader2 size={18} className="animate-spin" /> : <Download size={18} />}
              <span>{busy === "download" ? "Generating…" : `Download ${opts.format.toUpperCase()}`}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
