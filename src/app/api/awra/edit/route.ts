import { runEdit } from "@/lib/awra/server/assist";
import { guarded } from "@/lib/awra/server/guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Explicit user action only. One AI request (+ at most one fallback), no web access.
export const POST = (req: Request) => guarded(req, "edit", 50000, (body, signal) => runEdit(body, { signal }));
