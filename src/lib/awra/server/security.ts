import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { AwraError } from "./errors.ts";

const BLOCKED_SUFFIXES = [".localhost", ".local", ".internal", ".lan", ".home", ".corp", ".intranet", ".localdomain"];

function v4Private(ip: string): boolean {
  const [a, b, c] = ip.split(".").map(Number);
  return (
    a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 192 && b === 88 && c === 99) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113)
  );
}

function expandV6(ip: string): number[] | null {
  let s = ip.split("%")[0].toLowerCase();
  const m = s.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (m) {
    const p = m[1].split(".").map(Number);
    s = s.slice(0, -m[1].length) + ((p[0] << 8) | p[1]).toString(16) + ":" + ((p[2] << 8) | p[3]).toString(16);
  }
  const [h, t] = s.split("::");
  const head = h ? h.split(":") : [];
  const tail = t !== undefined && t ? t.split(":") : [];
  const fill = s.includes("::") ? 8 - head.length - tail.length : 0;
  if (fill < 0) return null;
  const parts = [...head, ...Array(fill).fill("0"), ...tail].map((x) => parseInt(x || "0", 16));
  return parts.length === 8 && parts.every((x) => x >= 0 && x <= 0xffff) ? parts : null;
}

/** True if the IP (v4 or v6, any textual form) is non-public. Unparseable → treated as unsafe. */
export function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) return v4Private(ip);
  if (!net.isIPv6(ip)) return true;
  const g = expandV6(ip);
  if (!g) return true;
  const embedded = (hi: number, lo: number) => v4Private(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
  if (g.every((x) => x === 0) || (g.slice(0, 7).every((x) => x === 0) && g[7] === 1)) return true; // :: and ::1
  if (g.slice(0, 5).every((x) => x === 0) && (g[5] === 0xffff || g[5] === 0)) return embedded(g[6], g[7]); // mapped / compat
  if (g[0] === 0x64 && g[1] === 0xff9b) return embedded(g[6], g[7]); // NAT64
  if (g[0] === 0x2002) return embedded(g[1], g[2]); // 6to4
  if ((g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xfe00) === 0xfc00 || (g[0] & 0xff00) === 0xff00) return true;
  if (g[0] === 0x2001 && (g[1] === 0xdb8 || g[1] === 0)) return true; // doc / teredo
  if ((g[0] & 0xe000) !== 0x2000) return true; // outside global unicast 2000::/3
  return false;
}

/** Syntactic validation (no DNS). WHATWG URL already normalizes decimal/hex/octal IPv4 to dotted form. */
export function parsePublicUrl(raw: string): URL {
  let u: URL;
  try { u = new URL(raw.trim()); } catch { throw new AwraError("INVALID_URL", "Not a valid URL"); }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new AwraError("INVALID_URL", "Only http(s) URLs are allowed");
  if (u.username || u.password) throw new AwraError("UNSAFE_URL", "URLs with embedded credentials are not allowed");
  const host = u.hostname.replace(/^\[|\]$/g, "").toLowerCase().replace(/\.$/, "");
  if (!host) throw new AwraError("INVALID_URL", "Missing host");
  if (host === "localhost" || BLOCKED_SUFFIXES.some((s) => host.endsWith(s)))
    throw new AwraError("UNSAFE_URL", "Local or internal hosts are not allowed");
  if (net.isIP(host)) {
    if (isPrivateIp(host)) throw new AwraError("UNSAFE_URL", "Private or reserved IP addresses are not allowed");
  } else if (!host.includes(".") || /^[\d.x]+$/i.test(host)) {
    throw new AwraError("UNSAFE_URL", "Host is not a public domain name");
  }
  return u;
}

/** Syntactic + DNS validation (bounded 4s lookup). Use before handing a URL to any external extraction provider. */
export async function assertPublicUrl(raw: string, dnsTimeoutMs = 4_000): Promise<URL> {
  const u = parsePublicUrl(raw);
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (!net.isIP(host)) {
    let addrs: dns.LookupAddress[];
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      addrs = await Promise.race([
        dns.promises.lookup(host, { all: true }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new AwraError("TIMEOUT", "Domain DNS lookup timed out")), dnsTimeoutMs);
        }),
      ]);
    } catch (e) {
      if (e instanceof AwraError) throw e;
      throw new AwraError("WEBSITE_INACCESSIBLE", "Domain could not be resolved");
    } finally {
      if (timer) clearTimeout(timer);
    }
    if (!addrs.length || addrs.some((a) => isPrivateIp(a.address)))
      throw new AwraError("UNSAFE_URL", "Domain resolves to a private or reserved address");
  }
  return u;
}

// DNS-pinned lookup: validation happens at connection time on the exact address used (defeats rebinding).
const safeLookup = ((hostname: string, options: dns.LookupOptions, cb: (...a: unknown[]) => void) => {
  dns.lookup(hostname, { ...options, all: true }, (err, addrs) => {
    if (err) return cb(err);
    const list = addrs as dns.LookupAddress[];
    const ok = list.filter((a) => !isPrivateIp(a.address));
    if (!ok.length || ok.length !== list.length)
      return cb(new AwraError("UNSAFE_URL", "Domain resolves to a private or reserved address"));
    if (options.all) return cb(null, ok);
    cb(null, ok[0].address, ok[0].family);
  });
}) as unknown as net.LookupFunction;

export const DEFAULT_TYPES = ["text/html", "application/xhtml+xml", "text/plain", "text/xml", "application/xml"];

export type SafeResponse = {
  finalUrl: string; status: number; contentType: string; headers: http.IncomingHttpHeaders; body: Buffer; redirects: number;
};
export type SafeFetchOpts = {
  timeoutMs?: number; maxBytes?: number; maxRedirects?: number; accept?: string[];
  signal?: AbortSignal; headers?: Record<string, string>;
};

/** SSRF-safe GET: validates every hop, pins DNS, caps total time/size/redirects across hops, checks content type. */
export async function safeFetch(rawUrl: string, o: SafeFetchOpts = {}): Promise<SafeResponse> {
  const { timeoutMs = 10_000, maxBytes = 2_000_000, maxRedirects = 4, accept = DEFAULT_TYPES } = o;
  const deadline = Date.now() + timeoutMs;
  let url = parsePublicUrl(rawUrl);
  for (let hop = 0; ; hop++) {
    const remaining = deadline - Date.now();
    if (remaining <= 200) throw new AwraError("TIMEOUT", "Request timed out");
    const res = await once(url, remaining, maxBytes, accept, o);
    if ([301, 302, 303, 307, 308].includes(res.status) && res.location) {
      if (hop >= maxRedirects) throw new AwraError("WEBSITE_INACCESSIBLE", "Too many redirects");
      let nextRaw: string;
      try { nextRaw = new URL(res.location, url).toString(); }
      catch { throw new AwraError("INVALID_URL", "Invalid redirect target"); }
      url = parsePublicUrl(nextRaw); // re-validate each redirect target
      continue;
    }
    return { finalUrl: url.toString(), status: res.status, contentType: res.contentType, headers: res.headers, body: res.body, redirects: hop };
  }
}

function once(url: URL, timeoutMs: number, maxBytes: number, accept: string[], o: SafeFetchOpts) {
  return new Promise<{ status: number; location?: string; contentType: string; headers: http.IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
    if (o.signal?.aborted) return reject(new AwraError("CANCELLED", "Research cancelled"));
    const lib = url.protocol === "https:" ? https : http;
    let done = false;
    const onAbort = () => fail(new AwraError("CANCELLED", "Research cancelled"));
    const cleanup = () => { clearTimeout(timer); o.signal?.removeEventListener("abort", onAbort); };
    const fail = (e: AwraError) => { if (!done) { done = true; req.destroy(); cleanup(); reject(e); } };
    const finish = (val: { status: number; location?: string; contentType: string; headers: http.IncomingHttpHeaders; body: Buffer }) => {
      if (!done) { done = true; cleanup(); resolve(val); }
    };
    const req = lib.request(url, {
      method: "GET", lookup: safeLookup, agent: false,
      headers: { "user-agent": "AWRA-Research/0.1 (+public research assistant)", accept: accept.join(","), "accept-encoding": "identity", ...o.headers },
    }, (res) => {
      const status = res.statusCode ?? 0;
      const contentType = String(res.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
      if (status >= 300 && status < 400 && res.headers.location) {
        res.resume();
        return finish({ status, location: String(res.headers.location), contentType, headers: res.headers, body: Buffer.alloc(0) });
      }
      if (status >= 400) { res.resume(); return finish({ status, contentType, headers: res.headers, body: Buffer.alloc(0) }); }
      if (contentType && !accept.includes(contentType)) { res.resume(); return fail(new AwraError("UNSUPPORTED_CONTENT", `Unsupported content type: ${contentType}`)); }
      const len = Number(res.headers["content-length"] ?? 0);
      if (len > maxBytes) { res.resume(); return fail(new AwraError("UNSUPPORTED_CONTENT", "Response too large")); }
      const chunks: Buffer[] = []; let size = 0;
      res.on("data", (c: Buffer) => { size += c.length; if (size > maxBytes) return fail(new AwraError("UNSUPPORTED_CONTENT", "Response too large")); chunks.push(c); });
      res.on("end", () => finish({ status, contentType, headers: res.headers, body: Buffer.concat(chunks) }));
      res.on("error", () => fail(new AwraError("WEBSITE_INACCESSIBLE", "Connection error")));
    });
    const timer = setTimeout(() => fail(new AwraError("TIMEOUT", "Request timed out")), timeoutMs);
    o.signal?.addEventListener("abort", onAbort, { once: true });
    req.on("error", (e) => fail(e instanceof AwraError || (e as { cause?: unknown }).cause instanceof AwraError
      ? ((e as { cause?: AwraError }).cause ?? (e as AwraError)) : new AwraError("WEBSITE_INACCESSIBLE", "Website could not be reached")));
    req.end();
  });
}
