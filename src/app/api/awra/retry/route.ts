import { env } from "@/lib/awra/server/env";
import { checkApiAccess, readBoundedJson } from "@/lib/awra/server/guard";
import { retryReportAnalysis } from "@/lib/awra/server/orchestrator";
import type { ProgressEvent } from "@/lib/awra/schema";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const g = globalThis as unknown as { __awraActive?: boolean };

/**
 * Explicit user-triggered recovery endpoint: resumes AI synthesis using already-collected
 * report evidence. Never performs website crawling, page extraction, or external searches.
 */
export async function POST(req: Request) {
  const denied = checkApiAccess(req, "research");
  if (denied) return denied;
  const parsed = await readBoundedJson(req, 1_500_000);
  if (!parsed.ok) return parsed.response;
  const body = parsed.body;
  if (g.__awraActive) {
    return Response.json({ error: { code: "BUSY", message: "A research job is already running" } }, { status: 409 });
  }
  g.__awraActive = true;

  const enc = new TextEncoder();
  const timeoutMs = env.jobTimeoutMs();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (e: ProgressEvent) => {
        try {
          controller.enqueue(enc.encode(JSON.stringify(e) + "\n"));
        } catch { /* client disconnected */ }
      };
      try {
        await retryReportAnalysis(body, send, req.signal, { maxDurationMs: timeoutMs });
      } catch {
        send({ type: "error", error: { code: "FAILED", message: "Retry AI Analysis failed unexpectedly" } });
      } finally {
        g.__awraActive = false;
        try {
          controller.close();
        } catch { /* closed */ }
      }
    },
  });

  return new Response(stream, {
    headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" },
  });
}
