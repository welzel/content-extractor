# ADR-001: Architecture for v1

Date: 2026-12-15 | Status: accepted (documented, no approval round, per decision 6a+b)

## Decisions

| Area | Decision | Why | Rejected |
|---|---|---|---|
| Server language | TypeScript (Node 22) | one language for server and web UI; good libs for feeds, HTML extraction, YouTube (`youtubei.js`) | Python (only YouTube libs are better; covered by `yt-dlp` binary), Go |
| Web framework | Hono + `@hono/node-server` | small, typed, fast | Next.js (not needed for an internal SPA), Express |
| Client (v1) | React SPA (Vite), served by the server | browser UI, testable here; Mac wrapper later | SwiftUI (cannot build here), Tauri / Electron (later wrapper) |
| Database | Postgres 16 + pgvector | one store for content, graph, search, embeddings, queue; easy backup (`pg_dump`) | SQLite (weak concurrency for workers), separate graph DB |
| Graph storage | node / edge tables in Postgres, recursive CTE queries | target ~100k edges, depth ≤ 3: fits Postgres; no second system to operate | Neo4j, Memgraph, Apache AGE (extra ops, revisit if depth-3 queries miss p90 < 1 s) |
| Full-text search | Postgres `tsvector` | enough for ~100k items | Meilisearch |
| Queue + scheduler | own table-based queue (`SELECT ... FOR UPDATE SKIP LOCKED`) + interval scheduler | no extra dependency, testable in-process, retries and backoff under our control | pg-boss (fine, but harder to test with embedded Postgres), Redis |
| SQL access | plain SQL + small helper, SQL migrations | transparent, works with `pg` and embedded PGlite for tests | ORM |
| Tests | Vitest + PGlite (Postgres in WASM, with pgvector) | full pipeline tests without Docker | |
| LLM | OpenRouter (OpenAI-compatible API), model configurable | user decision; one key for many models; JSON schema output | direct provider APIs |
| Web search (stage 2) | OpenRouter `openrouter:web_search` server tool, engine Exa | same key; Exa leads on people search | Brave, Tavily (separate keys) |
| Runtime v1 | Docker Compose on the user's Mac: `db` (pgvector) + `app` (Node + Python `yt-dlp`) | user decision 4a; home IP avoids YouTube cloud-IP blocking | cloud server (later) |
| Images, exports | local volume (`/data/assets`) | v1 runs locally | S3 / R2 (later) |
| Auth (v1) | single shared password from env (`APP_PASSWORD`), session cookie; users table for attribution | local internal tool; SSO later | managed auth (overkill locally) |

## Consequences
- Moving to a server later: same Compose file on an EU VPS; YouTube then needs a residential proxy or a paid transcript API (provider chain already supports it).
- Mac app later: wrap the SPA (Tauri) or build SwiftUI against the same API.
- Revisit graph storage when entity count passes ~50k or depth-3 p90 > 1 s.
