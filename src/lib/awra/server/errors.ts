export type ErrorCode =
  | "INVALID_URL" | "UNSAFE_URL" | "WEBSITE_INACCESSIBLE" | "EXTRACTION_FAILED" | "UNSUPPORTED_CONTENT"
  | "MISSING_API_KEY" | "RATE_LIMITED" | "PROVIDER_UNAVAILABLE" | "QUOTA_EXHAUSTED" | "TIMEOUT"
  | "BUDGET_EXHAUSTED" | "CANCELLED" | "INVALID_CREDENTIALS" | "INVALID_REQUEST" | "MODEL_UNAVAILABLE";

export class AwraError extends Error {
  constructor(
    public code: ErrorCode,
    message: string,
    public opts: { provider?: string; retryAfterMs?: number; status?: number } = {},
  ) {
    super(message);
    this.name = "AwraError";
  }
  toJSON() {
    return { error: { code: this.code, message: this.message, provider: this.opts.provider, retryAfterMs: this.opts.retryAfterMs } };
  }
}
export const isAwraError = (e: unknown): e is AwraError => e instanceof AwraError;
