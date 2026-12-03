// Static mock data for the AWRA UI phase. No network / API calls are made anywhere in AWRA UI.
export type Source = { id: number; title: string; url: string; excerpt: string; status: "ok" | "error"; extra?: string[] };
export type Section = { id: string; heading: string; body: string; cites: number[] };
export type Activity = { label: string; detail: string };

export const RECENT = [
  { id: "r1", title: "Stripe pricing model and fee structure", url: "stripe.com/pricing", when: "2h ago", mode: "Deep" },
  { id: "r2", title: "Vercel edge runtime limitations", url: "vercel.com/docs/functions", when: "Yesterday", mode: "Standard" },
  { id: "r3", title: "Linear's public product roadmap", url: "linear.app/next", when: "Mon", mode: "Quick" },
  { id: "r4", title: "Supabase security posture overview", url: "supabase.com/security", when: "Last week", mode: "Deep" },
];

import { MODE_LABELS } from "./modes";
export const MODES: readonly string[] = MODE_LABELS;
export const DEPTHS = ["Quick", "Standard", "Deep"] as const;
export const CITATION_STYLES = ["Key claims cited", "Fully cited", "Source list only"] as const;

export const SOURCES: Source[] = [
  { id: 1, title: "Pricing — Acme Platform", url: "https://acme.example/pricing", status: "ok",
    excerpt: "Usage-based plans start at $0 with a generous free tier. Teams pay per seat, with volume discounts applied automatically above 50 seats." },
  { id: 2, title: "Documentation — Rate limits", url: "https://acme.example/docs/limits", status: "ok",
    excerpt: "Requests are limited to 100 per second per project. Burst capacity of 300 requests is available for up to 10 seconds before throttling begins." },
  { id: 3, title: "Security overview", url: "https://acme.example/security", status: "ok",
    excerpt: "Data is encrypted at rest with AES-256 and in transit using TLS 1.3. SOC 2 Type II reports are available under NDA." },
  { id: 4, title: "Changelog — March", url: "https://acme.example/changelog/march", status: "error",
    excerpt: "" },
];

export const SECTIONS: Section[] = [
  { id: "s1", heading: "Overview", cites: [1],
    body: "Acme is a usage-based developer platform with a free entry tier and per-seat team pricing. The site positions itself around fast onboarding and predictable scaling costs." },
  { id: "s2", heading: "Limits and performance", cites: [2],
    body: "Each project is capped at 100 requests per second, with a short burst allowance of 300. Heavy workloads should plan for throttling beyond that window." },
  { id: "s3", heading: "Security and compliance", cites: [3],
    body: "Encryption is applied at rest (AES-256) and in transit (TLS 1.3). A SOC 2 Type II report exists but is only shared under NDA, so independent verification is not possible from public pages." },
  { id: "s4", heading: "Open questions", cites: [4],
    body: "Recent product changes could not be verified because the March changelog failed to load. Retry the source before relying on claims about new features." },
];

export const TIMELINE: Activity[] = [
  { label: "Fetched page", detail: "acme.example — 4 linked pages queued" },
  { label: "Extracted content", detail: "3 pages parsed, 1 failed" },
  { label: "Ranked passages", detail: "12 passages kept of 41" },
  { label: "Drafted report", detail: "4 sections, 4 citations" },
];

export const CHAT_REPLIES = [
  "Based on the sources, the rate limit is 100 req/s with a 300 burst [2]. This is a UI preview, so replies are canned and no model is called.",
  "Pricing is usage-based with per-seat team plans [1]. Connect a real backend later to get live answers.",
];
