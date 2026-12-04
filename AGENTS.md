<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->

## AWRA AI Provider & Research Engine Rules

- **Traffic-aware free-tier AI routing order:**
  1. `GEMINI_MODEL=gemini-3.8-flash` (Google AI Studio Free Tier)
  2. `GEMINI_FLASH_LITE_MODEL=gemini-3.8-flash-lite` (automatically skipped under `FREE_TIER_ONLY=true` unless Google confirms a text-generation endpoint; only `gemini-3.8-flash-lite-tts` is currently documented)
  3. `GEMINI_FALLBACK_MODEL=gemini-3.5-flash-lite` (Google AI Studio Free Tier, reuses `GEMINI_API_KEY`)
  4. `GROQ_MODEL=openai/gpt-oss-120b` (Groq Free Plan, 8,000 TPM budget-aware input compaction)
  5. `OPENROUTER_MODEL=openrouter/free` (OpenRouter zero-cost Free Models Router)
- **Strict free-tier & secret safety:** Keep all API keys server-side (`src/lib/awra/server/env.ts`), never log secrets, never silently activate paid models, never run background probe/test calls, and count every AI/search/page attempt against per-depth budgets (`Quick: 3p/1s/2ai`, `Standard: 8p/3s/3ai`, `Deep: 15p/5s/5ai`).
