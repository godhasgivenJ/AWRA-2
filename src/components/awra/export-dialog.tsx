"use client";
import { AlertTriangle, Check, Copy, Download, Eye, FileText, Loader2, Upload, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { TEMPLATES, type DocData, type DocStyle, type TemplateId } from "@/lib/awra/doc";
import {
  buildExportFilename, defaultExportOptions, exportHtml, exportJson, exportMarkdown,
  safeLogoDataUrl, type ExportOptions,
} from "@/lib/awra/export";
import type { StoredChatMsg } from "@/lib/awra/storage";

type Props = {
  d: DocData;
  style: DocStyle;
  chat?: StoredChatMsg[];
  initialOpts?: Partial<ExportOptions>;
  onOptsChange?: (opts: ExportOptions) => void;
  onClose: () => void;
};

const FORMATS: [ExportOptions["format"], string, "pdf" | "md" | "html" | "json"][] = [
  ["pdf", "PDF Document (.pdf)", "pdf"],
  ["markdown", "Markdown (.md)", "md"],
  ["html", "Standalone HTML (.html)", "html"],
  ["json", "AWRA Backup (.json)", "json"],
];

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

export function ExportDialog({ d, style, chat = [], initialOpts, onOptsChange, onClose }: Props) {
  const [opts, setOpts] = useState<ExportOptions>(() => ({
    ...defaultExportOptions(style),
    ...initialOpts,
    template: style.template,
    accent: style.accent,
    includeSummary: style.showSummary,
    includeToc: style.showToc,
    includeSources: style.showSources,
  }));
  const [busy, setBusy] = useState<"preview" | "download" | null>(null);
  const [err, setErr] = useState("");
  const [copied, setCopied] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const cancelRef = useRef(false);
  const inFlight = useRef(false);

  const update = (patch: Partial<ExportOptions>) => {
    setOpts((prev) => {
      const next = { ...prev, ...patch };
      onOptsChange?.(next);
      return next;
    });
  };

  // Release temporary PDF object URL whenever replaced or dialog unmounts.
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
  };

  async function buildPdf(): Promise<Blob | null> {
    if (inFlight.current) return null;
    inFlight.current = true;
    cancelRef.current = false;
    setErr("");
    try {
      const { generatePdfBlob } = await import("@/lib/awra/pdf-document");
      const blob = await generatePdfBlob(d, effectiveStyle, opts);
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
        const json = exportJson(d, effectiveStyle, opts, chat);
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
      else { setErr(""); update({ logoDataUrl: val }); }
    };
    reader.readAsDataURL(file);
  }

  const filenamePreview = buildExportFilename(
    opts.customTitle || d.report.title,
    d.report.researchDate,
    FORMATS.find((f) => f[0] === opts.format)?.[2] ?? "pdf",
  );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-3" onClick={() => { cancelRef.current = true; onClose(); }}>
      <div
        role="dialog"
        aria-label="Export report"
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-lg border bg-aw-surface text-xs text-aw-fg shadow-2xl"
      >
        <div className="flex items-center justify-between border-b px-4 py-2.5">
          <div className="flex items-center gap-2 font-medium text-sm">
            <FileText size={15} className="text-aw-accent" />
            <span>Export report</span>
            <span className="font-aw-mono text-[11px] font-normal text-aw-muted">· local generation, 0 API calls</span>
          </div>
          <button onClick={() => { cancelRef.current = true; onClose(); }} aria-label="Close export dialog" className="rounded p-1 text-aw-muted hover:bg-aw-elevated hover:text-aw-fg">
            <X size={15} />
          </button>
        </div>

        <div className="grid min-h-0 flex-1 gap-4 overflow-y-auto p-4 md:grid-cols-2">
          <div className="space-y-3">
            <div>
              <p className="mb-1 text-aw-muted">Format</p>
              <div className="grid grid-cols-2 gap-1.5">
                {FORMATS.map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => update({ format: id })}
                    aria-pressed={opts.format === id}
                    className={`rounded border px-2.5 py-1.5 text-left ${opts.format === id ? "border-aw-accent bg-aw-elevated font-medium" : "text-aw-muted hover:text-aw-fg"}`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <p className="mb-1 text-aw-muted">Document template</p>
              <div className="grid grid-cols-3 gap-1">
                {(Object.keys(TEMPLATES) as TemplateId[]).map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => update({ template: t, accent: TEMPLATES[t].accent })}
                    aria-pressed={opts.template === t}
                    className={`rounded border px-2 py-1.5 text-left ${opts.template === t ? "border-aw-accent bg-aw-elevated" : "text-aw-muted hover:text-aw-fg"}`}
                  >
                    <span className="block text-[11px] font-semibold" style={{ color: TEMPLATES[t].accent }}>Aa</span>
                    {TEMPLATES[t].label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center justify-between">
              <span className="text-aw-muted">Accent color</span>
              <input type="color" value={opts.accent} onChange={(e) => update({ accent: e.target.value })} aria-label="Accent color" className="h-6 w-10 cursor-pointer bg-transparent" />
            </div>

            <div className="space-y-1.5 border-t pt-2.5">
              <p className="text-aw-muted">Included sections & metadata</p>
              {([
                ["includeSummary", "Include executive summary"],
                ["includeToc", "Include table of contents"],
                ["includeMethodology", "Include research methodology"],
                ["includeSources", "Include source appendix"],
                ["includeExcerpts", "Include supporting source excerpts"],
                ["includePageNumbers", "Include page numbers (PDF)"],
                ["includeBranding", "Include AWRA branding"],
              ] as const).map(([key, label]) => (
                <label key={key} className="flex items-center justify-between">
                  <span>{label}</span>
                  <input type="checkbox" checked={opts[key]} onChange={(e) => update({ [key]: e.target.checked })} className="accent-[#f54e00]" />
                </label>
              ))}
              {!opts.includeSources && (
                <p role="alert" className="flex items-start gap-1.5 rounded border border-amber-600/50 bg-amber-500/10 p-2 text-[11px] text-aw-fg">
                  <AlertTriangle size={13} className="mt-0.5 shrink-0 text-aw-accent" />
                  <span>Disabling the source appendix reduces research traceability and omits the full reference list.</span>
                </p>
              )}
            </div>
          </div>

          <div className="space-y-3">
            <div className="space-y-2">
              <p className="text-aw-muted">Optional custom branding (local only)</p>
              <label className="block">
                <span className="text-[11px] text-aw-muted">Custom report title</span>
                <input
                  value={opts.customTitle}
                  onChange={(e) => update({ customTitle: e.target.value })}
                  placeholder={d.report.title}
                  maxLength={200}
                  className="mt-0.5 h-7 w-full rounded border bg-aw-bg px-2 outline-none focus:border-aw-muted"
                />
              </label>
              <label className="block">
                <span className="text-[11px] text-aw-muted">Organization name</span>
                <input
                  value={opts.orgName}
                  onChange={(e) => update({ orgName: e.target.value })}
                  placeholder="Optional organization header"
                  maxLength={100}
                  className="mt-0.5 h-7 w-full rounded border bg-aw-bg px-2 outline-none focus:border-aw-muted"
                />
              </label>
              <div>
                <span className="block text-[11px] text-aw-muted">Logo (PNG/JPEG/WebP, max 200 KB, never uploaded)</span>
                <div className="mt-1 flex items-center gap-2">
                  <label className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded border px-2 hover:bg-aw-elevated">
                    <Upload size={12} />
                    <span>{opts.logoDataUrl ? "Replace logo" : "Choose image"}</span>
                    <input type="file" accept="image/png,image/jpeg,image/webp" onChange={(e) => onLogoUpload(e.target.files?.[0])} className="hidden" />
                  </label>
                  {opts.logoDataUrl && (
                    <>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={opts.logoDataUrl} alt="Uploaded logo preview" className="h-6 max-w-20 rounded border bg-white object-contain px-1" />
                      <button type="button" onClick={() => update({ logoDataUrl: "" })} className="text-aw-muted underline hover:text-aw-fg">Remove</button>
                    </>
                  )}
                </div>
              </div>
            </div>

            <div className="rounded border bg-aw-bg p-2.5 font-aw-mono text-[11px] text-aw-muted">
              <p className="truncate text-aw-fg">{filenamePreview}</p>
              <p className="mt-0.5">Citations: {style.citation === "full" ? "Fully cited" : style.citation === "key" ? "Key claims cited" : "Source list only"}</p>
            </div>

            {err && <p role="alert" className="rounded border border-aw-accent/60 p-2 text-aw-accent">{err}</p>}
          </div>

          {opts.format === "pdf" && previewUrl && (
            <div className="md:col-span-2">
              <div className="mb-1 flex items-center justify-between text-[11px] text-aw-muted">
                <span>PDF Preview</span>
                <button type="button" onClick={() => setPreviewUrl((old) => { if (old) URL.revokeObjectURL(old); return null; })} className="underline">Close preview</button>
              </div>
              <iframe src={previewUrl} title="Generated PDF preview" className="h-80 w-full rounded border bg-white" />
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t px-4 py-2.5">
          <button
            type="button"
            onClick={() => {
              navigator.clipboard?.writeText(exportMarkdown(d, effectiveStyle, opts));
              setCopied(true);
              setTimeout(() => setCopied(false), 1200);
            }}
            className="flex h-7 items-center gap-1.5 rounded border px-2.5 hover:bg-aw-elevated"
          >
            {copied ? <Check size={12} className="text-aw-accent" /> : <Copy size={12} />}
            <span>{copied ? "Copied Markdown" : "Copy Markdown"}</span>
          </button>

          <div className="flex items-center gap-2">
            {busy && (
              <button
                type="button"
                onClick={() => { cancelRef.current = true; setBusy(null); }}
                className="h-7 rounded border px-2.5 text-aw-muted hover:bg-aw-elevated hover:text-aw-fg"
              >
                Cancel
              </button>
            )}
            {opts.format === "pdf" && (
              <button
                type="button"
                disabled={!!busy}
                onClick={() => void onPreviewPdf()}
                className="flex h-7 items-center gap-1.5 rounded border px-3 hover:bg-aw-elevated disabled:opacity-40"
              >
                {busy === "preview" ? <Loader2 size={12} className="animate-spin" /> : <Eye size={12} />}
                <span>{busy === "preview" ? "Rendering…" : "Preview PDF"}</span>
              </button>
            )}
            <button
              type="button"
              disabled={!!busy}
              onClick={() => void onDownload()}
              className="flex h-7 items-center gap-1.5 rounded bg-aw-accent px-3 font-medium text-white hover:brightness-110 disabled:opacity-40"
            >
              {busy === "download" ? <Loader2 size={12} className="animate-spin" /> : <Download size={12} />}
              <span>{busy === "download" ? "Generating…" : `Download ${opts.format.toUpperCase()}`}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
