import { env } from "@/lib/awra/server/env";
import { checkApiAccess, readBoundedJson } from "@/lib/awra/server/guard";
import { runResearch } from "@/lib/awra/server/orchestrator";
import type { ProgressEvent } from "@/lib/awra/schema";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60; // Compatible with Vercel Hobby serverless ceiling

const g = globalThis as unknown as { __awraActive?: boolean };

// Live research: only runs on an explicit POST. Streams NDJSON progress events. One job at a time.
export async function POST(req: Request) {
  const denied = checkApiAccess(req, "research");
  if (denied) return denied;
  const parsed = await readBoundedJson(req, 20_000);
  if (!parsed.ok) return parsed.response;
  const body = parsed.body;
  if (g.__awraActive) return Response.json({ error: { code: "BUSY", message: "A research job is already running" } }, { status: 409 });
  g.__awraActive = true;

  const enc = new TextEncoder();
  const timeoutMs = env.jobTimeoutMs();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (e: ProgressEvent) => { try { controller.enqueue(enc.encode(JSON.stringify(e) + "\n")); } catch { /* client gone */ } };
      try {
        await runResearch(body, send, req.signal, { maxDurationMs: timeoutMs });
      } catch {
        send({ type: "error", error: { code: "FAILED", message: "Research failed unexpectedly" } });
      } finally {
        g.__awraActive = false;
        try { controller.close(); } catch { /* closed */ }
      }
    },
  });
  return new Response(stream, { headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" } });
}
