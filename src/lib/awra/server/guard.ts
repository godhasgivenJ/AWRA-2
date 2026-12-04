import { timingSafeEqual } from "node:crypto";
import { env } from "./env.ts";
import { AwraError, isAwraError } from "./errors.ts";

type Bucket = { count: number; resetAt: number };
type GlobalState = {
  __awraLocks?: Set<string>;
  __awraClientRates?: Map<string, Bucket>;
  __awraGlobalRate?: Bucket;
};
const g = globalThis as unknown as GlobalState;
const HOUR = 3600_000;
const STATUS: Record<string, number> = {
  INVALID_REQUEST: 400, INVALID_URL: 400, UNSAFE_URL: 400, MISSING_API_KEY: 503,
  RATE_LIMITED: 429, QUOTA_EXHAUSTED: 429, CANCELLED: 499, TIMEOUT: 504,
  INVALID_CREDENTIALS: 502, MODEL_UNAVAILABLE: 503,
};

function clientId(req: Request): string {
  const xff = req.headers.get("x-forwarded-for");
  if (xff) return xff.split(",")[0].trim().slice(0, 64) || "unknown";
  return req.headers.get("x-real-ip")?.trim().slice(0, 64) || "local";
}

function tokenMatches(provided: string, expected: string): boolean {
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Lightweight single-instance safeguards: same-origin, live-research toggle, optional access token,
 * per-client sliding window, and process-level hourly cap.
 * Note: in-memory counters are per-instance and do not enforce distributed limits across serverless containers.
 */
export function checkApiAccess(req: Request, kind: "research" | "assist"): Response | null {
  const origin = req.headers.get("origin");
  if (origin) {
    try {
      const originHost = new URL(origin).host;
      const directHost = (req.headers.get("host") ?? "").split(",")[0].trim();
      const forwardedHost = (req.headers.get("x-forwarded-host") ?? "").split(",")[0].trim();
      const allowedHosts = [directHost, forwardedHost].filter(Boolean);
      if (!allowedHosts.includes(originHost)) {
        return Response.json({ error: { code: "FORBIDDEN", message: "Cross-origin request rejected" } }, { status: 403 });
      }
    } catch {
      return Response.json({ error: { code: "FORBIDDEN", message: "Malformed Origin header" } }, { status: 403 });
    }
  }
  if (!env.liveResearchEnabled()) {
    return Response.json({
      error: {
        code: "LIVE_RESEARCH_DISABLED",
        message: "Live research is disabled on this deployment to protect shared free-tier keys. Use mock/demo mode or set ENABLE_LIVE_RESEARCH=true.",
      },
    }, { status: 503 });
  }
  const requiredToken = env.accessToken();
  if (requiredToken) {
    const provided = (req.headers.get("x-awra-token") ?? "").trim();
    if (!provided || !tokenMatches(provided, requiredToken)) {
      return Response.json({ error: { code: "UNAUTHORIZED", message: "Valid access token required for live research" } }, { status: 401 });
    }
  }

  const now = Date.now();
  const globalCap = env.maxGlobalJobsHour();
  if (!g.__awraGlobalRate || g.__awraGlobalRate.resetAt <= now) g.__awraGlobalRate = { count: 0, resetAt: now + HOUR };
  if (g.__awraGlobalRate.count >= globalCap) {
    const retryAfterSec = Math.max(1, Math.ceil((g.__awraGlobalRate.resetAt - now) / 1000));
    return Response.json(
      { error: { code: "QUOTA_EXHAUSTED", message: "Hourly server request cap reached. Please try again later.", retryAfterMs: retryAfterSec * 1000 } },
      { status: 429, headers: { "retry-after": String(retryAfterSec) } },
    );
  }

  const rates = (g.__awraClientRates ??= new Map());
  if (rates.size > 500) {
    for (const [k, v] of rates) if (v.resetAt <= now) rates.delete(k);
  }
  const key = `${kind}:${clientId(req)}`;
  const limit = kind === "research" ? env.maxResearchPerClientHour() : env.maxAssistPerClientHour();
  const cur = rates.get(key);
  const bucket = cur && cur.resetAt > now ? cur : { count: 0, resetAt: now + HOUR };
  if (bucket.count >= limit) {
    const retryAfterSec = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
    return Response.json(
      { error: { code: "RATE_LIMITED", message: `Rate limit reached (${limit} ${kind} requests/hour). Please wait before trying again.`, retryAfterMs: retryAfterSec * 1000 } },
      { status: 429, headers: { "retry-after": String(retryAfterSec) } },
    );
  }
  bucket.count++;
  rates.set(key, bucket);
  g.__awraGlobalRate.count++;
  return null;
}

export function resetRateLimitsForTest() {
  g.__awraClientRates?.clear();
  g.__awraGlobalRate = undefined;
  g.__awraLocks?.clear();
}

/** Streams request body up to maxBytes so oversized payloads cannot exhaust server memory. */
export async function readBoundedJson(req: Request, maxBytes: number): Promise<{ ok: true; body: unknown } | { ok: false; response: Response }> {
  const cl = Number(req.headers.get("content-length") ?? 0);
  if (Number.isFinite(cl) && cl > maxBytes) {
    return { ok: false, response: Response.json({ error: { code: "INVALID_REQUEST", message: "Request too large" } }, { status: 413 }) };
  }
  let text = "";
  if (req.body) {
    const reader = req.body.getReader();
    const dec = new TextDecoder();
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          return { ok: false, response: Response.json({ error: { code: "INVALID_REQUEST", message: "Request too large" } }, { status: 413 }) };
        }
        text += dec.decode(value, { stream: true });
      }
      text += dec.decode();
    } catch {
      return { ok: false, response: Response.json({ error: { code: "INVALID_REQUEST", message: "Could not read request body" } }, { status: 400 }) };
    }
  } else {
    text = await req.text();
    if (text.length > maxBytes) {
      return { ok: false, response: Response.json({ error: { code: "INVALID_REQUEST", message: "Request too large" } }, { status: 413 }) };
    }
  }
  try {
    return { ok: true, body: JSON.parse(text) };
  } catch {
    return { ok: false, response: Response.json({ error: { code: "INVALID_REQUEST", message: "Invalid JSON" } }, { status: 400 }) };
  }
}

/** Shared guard for AI endpoints: access checks, bounded JSON read, single in-flight request per endpoint. */
export async function guarded(req: Request, name: string, maxChars: number, run: (body: unknown, signal: AbortSignal) => Promise<unknown>) {
  const denied = checkApiAccess(req, "assist");
  if (denied) return denied;
  const parsed = await readBoundedJson(req, maxChars);
  if (!parsed.ok) return parsed.response;
  const locks = (g.__awraLocks ??= new Set());
  if (locks.has(name)) return Response.json({ error: { code: "BUSY", message: "A request is already in progress" } }, { status: 409 });
  locks.add(name);
  try { return Response.json(await run(parsed.body, req.signal)); }
  catch (e) {
    const err = isAwraError(e) ? e : new AwraError("PROVIDER_UNAVAILABLE", "Request failed");
    return Response.json(err.toJSON(), { status: STATUS[err.code] ?? 502 });
  } finally { locks.delete(name); }
}
