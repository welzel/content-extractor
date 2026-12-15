# Content Extractor

Internal research tool: collects content from YouTube, blogs, Substack and Medium, condenses every item into one core insight and one action (plus hypotheses, processes, claims, entities, topics), and keeps sources in sync.

Specs: `docs/specs/`. Decisions: `docs/decisions/`. Research: `docs/research/`.

## Status

| Stage | Content | State |
|---|---|---|
| 1 | YouTube + Blog / Substack / Medium, pipeline, extraction, library, insights, collections, source status, bulk add, exports, cost limit | **done, needs live test** |
| 2 | People, discovery, graph, review queue | next |
| 3 | Hacker News, podcasts, web pages, topics over time, quarterly reports, bulk export, insight clusters | planned |

## Run on your Mac (Docker)

Needs Docker Desktop.

```sh
git clone https://github.com/welzel/content-extractor && cd content-extractor
cp .env.example .env        # set APP_PASSWORD, SESSION_SECRET, OPENROUTER_API_KEY
docker compose up -d --build
open http://localhost:8080
```

The first person to sign in becomes admin. Everyone signs in with the team password plus their own name and email.

The app is bound to `127.0.0.1` (only your Mac). To share it on your network, change the port mapping in `docker-compose.yml`.

### Without Docker (trial mode)

Uses embedded Postgres (PGlite) in a folder. Needs Node 22 and `yt-dlp` (`brew install yt-dlp deno`).

```sh
npm install && npm run web:build
cp .env.example .env && echo "DATABASE_URL=pglite:./data/pg" >> .env
set -a && . ./.env && set +a && npm start
```

PGlite runs one connection; fine for trying it out, use Docker for daily use.

## How to use

1. **Sources** → paste a channel, playlist, blog, Substack or Medium URL. The app analyzes it (items available, date range, frequency, cost) and asks for a backfill: none, last N, since date, all.
2. **Add URLs** → paste many links at once (videos, articles, channels, feeds). Preview shows type and duplicates before anything is fetched.
3. **Insights** → core insights and actions across everything; filter by topic, kind, actionability; add to collections; mark as used.
4. **Library** → every item with state, full text or transcript (timestamps link into the video), extraction details, exports (md, txt, json, srt, vtt).
5. **Settings** → monthly budget, extraction model, LLM usage, transcript provider success, dead jobs, users, audit log.

Sources are checked automatically: YouTube every 30 min, feeds every 60 min. New YouTube videos are retried for up to a day because auto-captions appear late.

## Costs

Every LLM call is logged with its cost (OpenRouter reports it). When the monthly budget is reached, extraction pauses (items stay `fetched`) and resumes next month or when an admin raises the budget.

## Backup

```sh
docker compose exec db pg_dump -U app content | gzip > backup-$(date +%F).sql.gz
docker run --rm -v content-extractor_appdata:/data -v "$PWD":/b alpine tar czf /b/assets-$(date +%F).tgz /data
```

## Development

```sh
npm install
npm test             # Vitest + embedded Postgres, no network needed
npm run typecheck
npm run dev          # API + worker on :8080 (needs DATABASE_URL)
npm run web:dev      # UI with hot reload on :5173, proxies /api
DATABASE_URL=pglite:./data/demo npm run demo:seed   # demo data, fake LLM
```

### Layout

| Path | What |
|---|---|
| `src/connectors/` | source types: resolve, analyze, backfill, poll |
| `src/youtube/` | URL parsing, transcript provider chain (yt-dlp, youtubei.js) |
| `src/pipeline/` | full-text extraction, images |
| `src/extraction/` | LLM schema, prompt, map-reduce, evidence rule |
| `src/jobs/`, `src/queue/` | job handlers, table-based queue, worker, scheduler |
| `src/api/` | REST API, auth, bulk add, exports |
| `web/` | React UI |
| `test/` | tests and fixtures |

### Rules worth knowing
- **Evidence rule:** every extracted insight, hypothesis, process, claim, entity and relation must quote the content verbatim; anything without a matching quote is dropped and kept in `extractions.dropped` for review.
- **Dedupe:** items are unique by type + canonical URL / video id; identical content is marked `duplicate` and not extracted twice.
- **Transcripts** run from your Mac's home connection. Running on a cloud server later needs a residential proxy or a paid transcript API (see `docs/research/R-data-access.md`).
