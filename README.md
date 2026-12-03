# AWRA — AI Website Research Assistant

AWRA is a personal, free-tier Next.js web application for evidence-grounded website research. It discovers public pages, extracts structured text and public PDFs, runs optional external web search, verifies claims and conflicting values, renders an editable cited report workspace, exports to PDF/Markdown/HTML/JSON, and saves history locally in your browser.

## Main Features

- **Research workflow:** Single or multi-URL input (up to 3 sites), 12 deterministic research modes, Quick / Standard / Deep per-report budgets, optional questionnaire, editable research plan, and development mock mode (zero API calls).
- **Evidence pipeline:** SSRF-protected fetching (`Fetch + Cheerio` -> `Jina Reader` -> `Firecrawl`), deterministic `robots.txt`/sitemap discovery, `Tavily` -> `Firecrawl` search, text-based PDF extraction, conflict detection, citation verification, and graceful partial reports on failure, timeout, or cancellation.
- **Report workspace:** Three-panel workspace with outline, manual editing, undo/redo, section management, bounded AI section editing/regeneration, evidence-grounded follow-up chat, source filtering/exclusion, and six document templates.
- **Local exports & storage:** Client-side `@react-pdf/renderer` A4 PDF export (bundled open-source fonts, clickable citations/TOC/source URLs, preview & download), Markdown, sanitized standalone HTML, schema-versioned JSON backup/import, IndexedDB auto-save (`Dexie`), local history, and persisted preferences.

## Local Setup

```bash
npm install
cp .env.example .env.local
```

Configure at least one free-tier AI key (`GROQ_API_KEY`, `GEMINI_API_KEY` + explicit `GEMINI_MODEL`, or `OPENROUTER_API_KEY`) and optionally `TAVILY_API_KEY` or `FIRECRAWL_API_KEY` in `.env.local`. All keys stay server-side.

Run the application:

```bash
npm run dev        # Development server (http://localhost:3000)
npm run build      # Production build
npm run start      # Start production build
```

## Free-Tier Limitations & Safeguards

- **Per-report caps** (fallbacks & retries count): Quick `3 pages / 1 search / 2 AI`, Standard `8 pages / 3 searches / 3 AI`, Deep `15 pages / 5 searches / 5 AI`.
- **Free-tier gating:** `FREE_TIER_ONLY=true` rejects unapproved OpenRouter models and requires an explicit `GEMINI_MODEL`.
- **Zero idle calls:** Opening the app, Settings, History, saved reports, editing manually, switching templates, or exporting never triggers external API requests.
- **Public deployment guard:** In production (`NODE_ENV=production` / `VERCEL`), live research defaults to **disabled** (`demo/mock mode`) unless `ENABLE_LIVE_RESEARCH=true` is set. In-memory per-client/hourly rate limits (`RATE_LIMIT_*`) are best-effort per serverless container, not distributed across instances.

## Local Data Storage

Research history, edits, chat messages, and preferences are stored locally in the current browser (`IndexedDB` via Dexie and `localStorage`). Nothing is synced to a cloud database, and server API keys are never stored in browser storage. Export `.json` backups from History or the Export dialog for permanent copies.

## Deployment (Vercel Hobby)

1. Push the `AWRA` repository (confirm `.env.local` is not committed; `.gitignore` ignores `.env*` except `.env.example`).
2. Import the project in Vercel (Hobby tier), keeping root at `AWRA` and default Next.js build settings (`npm run build`).
3. Leave `ENABLE_LIVE_RESEARCH` unset for a safe public demo deployment, or add your provider keys plus `ENABLE_LIVE_RESEARCH=true` and `AWRA_ACCESS_TOKEN` for private use.
4. Note Vercel Hobby's serverless execution limit (`maxDuration = 60` s): AWRA enforces a 48 s internal job deadline on Vercel so long Deep jobs return a clearly labelled partial report with collected evidence rather than timing out abruptly.

## Known Limitations

- Live external API providers have not been live-tested during development (all validation used local fixtures and mocked provider responses).
- In-memory rate limits do not persist across serverless cold starts or multiple instances.
- PDF text extraction supports text-based PDFs only (no OCR); bundled PDF fonts cover Latin/Latin-Ext scripts (non-Latin scripts are disclosed rather than silently dropped; use HTML/Markdown export for full Unicode).
- If `AWRA_ACCESS_TOKEN` is set on the server, the UI does not yet include an access-token input field (intended for header-authenticated private testing or keeping public deployments in demo mode).
