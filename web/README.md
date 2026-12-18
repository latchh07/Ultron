# Ultron Web Frontend

Vite + React + TypeScript frontend for Ultron, wired to the real `content_integrity_engine` FastAPI backend (and bridged `web_manipulation_engine` routes).

## Commands

```bash
npm install      # install dependencies
npm run dev      # dev server on http://localhost:5173 (proxies API to :8000)
npm run lint     # ESLint checks
npm test         # Vitest unit tests (state machine + API client)
npm run build    # type-check and build static bundle into dist/
```

## Environment

Optional `.env` override:

- `VITE_API_BASE_URL` — Leave empty to use the Vite dev proxy or FastAPI static mount on the same origin.
- `VITE_DEV_PROXY_TARGET` — Override dev proxy backend target (defaults to `http://127.0.0.1:8000`).

## Routes

- `/` — Overview homepage with animated orb and engine links
- `/content-integrity` — Content Integrity workflow (`idle → running → result → summary`, supports `?trial=<id>` refresh resume)
- `/content-integrity/history` — Paginated trial history from Supabase
- `/content-integrity/trials/:id` — Deep-linked trial detail view
- `/web-manipulation` — Web Manipulation Engine evaluation UI (wired to `/api/*`)
