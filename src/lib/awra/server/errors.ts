export type ErrorCode =
  | "INVALID_URL"
  | "UNSAFE_URL"
  | "WEBSITE_INACCESSIBLE"
  | "EXTRACTION_FAILED"
  | "UNSUPPORTED_CONTENT"
  | "MISSING_API_KEY"
  | "RATE_LIMITED"
  | "PROVIDER_UNAVAILABLE"
  | "MODEL_OVERLOADED"
  | "QUOTA_EXHAUSTED"
  | "TIMEOUT"
  | "BUDGET_EXHAUSTED"
  | "CANCELLED"
  | "INVALID_CREDENTIALS"
  | "INVALID_REQUEST"
  | "REQUEST_TOO_LARGE"
  | "MODEL_UNAVAILABLE"
  | "MALFORMED_JSON"
  | "PLAN_ENTITY_MISMATCH";

export type ErrorMeta = {
  provider?: string;
  model?: string;
  status?: number;
  providerCode?: string;
  invalidField?: string;
  attempt?: number;
  retryAfterMs?: number;
  scope?: "model" | "provider" | "request";
  dailyQuota?: boolean;
};

/** Scrub any accidental credential-shaped substrings from upstream error messages before logging/returning. */
export function sanitizeErrorText(raw: string, maxLen = 220): string {
  return String(raw ?? "")
    .replace(/Bearer\s+[A-Za-z0-9._\-+/=]+/gi, "Bearer [REDACTED]")
    .replace(/\b(AIza[0-9A-Za-z\-_]{16,}|gsk_[0-9A-Za-z]{16,}|sk-or-v1-[0-9A-Za-z]{16,}|sk-[0-9A-Za-z\-_]{16,}|tvly-[0-9A-Za-z\-_]{12,}|fc-[0-9A-Za-z\-_]{12,})\b/g, "[REDACTED]")
    .replace(/([?&](?:key|api_key|apikey|token)=)[^&\s]+/gi, "$1[REDACTED]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

export class AwraError extends Error {
  public opts: ErrorMeta;
  constructor(
    public code: ErrorCode,
    message: string,
    opts: ErrorMeta = {},
  ) {
    super(sanitizeErrorText(message, 280));
    this.name = "AwraError";
    this.opts = {
      ...opts,
      providerCode: opts.providerCode ? sanitizeErrorText(opts.providerCode, 80) : undefined,
      invalidField: opts.invalidField ? sanitizeErrorText(opts.invalidField, 100) : undefined,
    };
  }
  toJSON() {
    return {
      error: {
        code: this.code,
        message: this.message,
        provider: this.opts.provider,
        model: this.opts.model,
        status: this.opts.status,
        providerCode: this.opts.providerCode,
        invalidField: this.opts.invalidField,
        attempt: this.opts.attempt,
        retryAfterMs: this.opts.retryAfterMs,
      },
    };
  }
}

export const isAwraError = (e: unknown): e is AwraError => e instanceof AwraError;
