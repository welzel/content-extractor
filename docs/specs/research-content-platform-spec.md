# Spec: Research Content Platform (working title)

Version 0.6 | 2026-12-14 | Status: Draft

Companion: `jobs-and-interface.md` (user jobs, system jobs, flows, screens).
Split: this doc = goal, scope, sources, architecture, data model, API, research, risks, phases. Jobs doc = what users and the system do, and the screens.

Changelog
- 0.6: consistency review. Terms unified (v1 / v2). New source types: podcast, web page. Feeds merged into sources. Item vs entity relations clarified. Entity types unified. Missing tables added (batches, tags, collections, embeddings). API extended to people, graph, insights, review, reports. Job list moved to jobs doc. Open questions consolidated.
- 0.5: internal tool only. Review policy by risk + undo cost.
- 0.4: technology decisions removed. Server + Mac client. Person graph in v1.
- 0.3: general research tool, multiple sources.
- 0.1 to 0.2: YouTube transcript spec.

---

## 1. Goal

An internal research tool, used by own employees, that:
1. collects text content (plus images) from public sources and keeps them in sync
2. condenses each item into actionable output: one core insight, one action, plus hypotheses, processes, claims
3. builds a graph of people, organizations, events, products and topics from that content
4. tracks how a person's topics change over time (quarterly reports)
5. exposes everything via a Mac client and an internal API

Constraints:
- Single organization, multi-user. One shared library, graph and review queue. No multi-tenancy, no billing.
- Text and images only. Audio / video only via an existing transcript (no in-house speech-to-text).
- EU hosting.

## 2. Scope

### 2.1 Source types

| Source | Add by | Sync | Content | Release |
|---|---|---|---|---|
| YouTube | channel, playlist, video URL | RSS + Data API | auto-captions (English) | v1 |
| Blog / RSS | site URL or feed URL | RSS / Atom / JSON Feed | feed + full-text extraction | v1 |
| Substack | publication URL | RSS (`/feed`) | free posts, full text | v1 |
| Medium | user, publication, tag URL | RSS | free posts, full text | v1 |
| Hacker News | story URL, keyword search, front page + score filter | HN API + Algolia | story, linked article, comments | v1 |
| Web page | single URL or URL list (e.g. conference agenda, speaker pages) | none, or re-fetch on schedule | full-text extraction | v1 |
| Podcast | podcast RSS | RSS | only episodes with a transcript (`podcast:transcript` tag or YouTube version) | v1 |
| Email newsletter | inbound address per source | inbound email | cleaned email | v2 |
| LinkedIn | tbd (R-8) | tbd | tbd | open |

Notes:
- **Web page** is needed for the graph: conference sites and agendas are the main source for events and speakers.
- **Podcast** is needed because discovery finds podcasts (own and guest). Without a transcript the episode is stored as metadata only (`no_content`). External transcription service: open question.

### 2.2 v1 scope
- Source types YouTube, Blog / RSS, Substack, Medium, HN, Web page, Podcast (with transcript)
- Source analysis before backfill
- Content pipeline: full text, cleaning, markdown, images
- Insight extraction (schema: jobs doc S5), always run on every item
- Person graph: add person with channel discovery, entity resolution, review queue, graph explorer
- Topic tracking, quarterly reports per person
- Library, insights, exports
- Prompt templates, run manually on 1..n items
- Internal API (used by the Mac client; session auth)
- Login with company accounts (SSO preferred), roles admin / member, audit log

### 2.3 v2 and later
- Email newsletters
- Auto-run of custom templates on new items of a source
- API keys for other internal integrations, webhooks
- Paywalled content (decision open)
- LinkedIn (after R-8)
- YouTube manual captions, languages beyond English (Chinese first)
- Image analysis (vision)
- Web client

## 3. Users and roles

| Role | Can do |
|---|---|
| Member | add sources and people, read everything, run templates, decide review classes A to C, class D up to the cost limit |
| Admin | member rights + users, settings, monthly cost limit, class D above the cost limit, hard deletes |
| API client (v2) | internal integrations via API key |

All content and decisions are shared. Every write is logged (user, time, before / after).

## 4. Source behaviour

User jobs and flows: jobs doc. This section covers source-specific rules.

### 4.1 Add source (all types)
- URL or query is detected and resolved (channel ID, feed URL, publication, HN search).
- Plain website URL: feed autodiscovery (`<link rel="alternate">`, common paths); if no feed, offer "Web page".
- A newsletter that also publishes on Substack, beehiiv or Ghost: suggest the RSS source.
- Duplicate check: one source per canonical feed; adding an existing source links to it.
- Pause, resume, remove (soft delete), filters per source.
- Acceptance: resolved within 10 s, or a clear error.

### 4.2 Source analysis and backfill
Shown after resolve; user decides backfill.

- Analysis: items available, date range, posting frequency, full text in feed or extraction needed, backfill method, **estimated cost (fetch + mandatory extraction)**, 3 latest items.
- Backfill modes: `none` | `last N` | `since date` | `all available`. Backfill can be started later.

| Source | Backfill method | Limit |
|---|---|---|
| YouTube | Data API uploads playlist | API quota (10k units / day default) |
| Blog / RSS | feed, then sitemap or archive pages | site structure, politeness |
| Substack | archive endpoint (unofficial) or sitemap | may change |
| Medium | feed only (~10 latest) | archive mostly not reachable |
| Hacker News | Algolia search API | full history |
| Podcast | full feed (usually complete) | transcripts often only for recent episodes |
| Web page | URL list or crawl of one section | politeness |

### 4.3 YouTube
- Channel URL forms: `/@handle`, `/channel/UC...`, `/c/name`. Video URL forms: `watch?v=`, `youtu.be/`, `/shorts/`, `/live/`, `/embed/`. Playlist: `list=`.
- New uploads via channel RSS (last ~15 entries); backfill via Data API.
- English auto-captions only. Captions appear with a delay: retry schedule in jobs doc S3.
- Filters per source: exclude Shorts, exclude live.
- Transcript fetching uses unofficial endpoints behind a provider interface (R-1).

### 4.4 Blog / RSS, Substack, Medium
- Polling default 60 min, conditional requests (ETag / Last-Modified).
- Truncated feed item: full text extracted from the article page.
- Paywalled item: available part stored, flag `paywalled`, processing continues.

### 4.5 Hacker News
- Single story by URL; keyword search (filters: min points, type story / Ask HN / Show HN); front page with score threshold.
- Per story: metadata + text; linked article fetched as related item.
- Comments: fetched once 7 days after posting; raw tree stored; discussion digest generated (arguments and counterarguments, new information, expert claims with author + link, sentiment). Timing and details: R-7.

### 4.6 Web page
- Single URL or list of URLs; optional scheduled re-fetch (e.g. agenda pages before an event).
- Change detection by content hash; a changed page creates a new content version.

### 4.7 Podcast
- Feed parsed for episodes; transcript taken from `podcast:transcript` (SRT, VTT, JSON, HTML) or from a matching YouTube video.
- No transcript: item stored with metadata only, state `no_content`.

### 4.8 Email newsletters (v2)
- Unique inbound address per source; confirmation emails shown in the UI, user confirms.
- Cleaning: tracking pixels, personal links, footers, unsubscribe blocks removed; raw email kept for a short retention period only.

### 4.9 LinkedIn (open)
Options for R-8: a) excluded, b) browser extension (user clips the post they view), c) manual paste, d) third-party provider (high legal risk). Profiles found by discovery are stored as links only.

### 4.10 Export
- All types: `md`, `txt`, `json`, `csv` (metadata). Transcripts also `srt`, `vtt`.
- Bulk ZIP (markdown + images). Options: timestamps, images, HN comments, extraction output.

## 5. Technical spec

### 5.1 Architecture (logical, technology neutral)

```
[Mac client] --+
[Web, later] --+--> [Server API] --> [Database: content, entities, graph, search, embeddings]
[API, v2]    --+         |                         ^
                         v                         |
                   [Job queue] -------------> [Workers]
                                               |  connectors, content pipeline,
                                               |  extraction, entity resolution,
                                               |  discovery, stats, topics, reports
                                               v
    [YouTube | feeds | websites | HN | podcasts | web search API | LLM API | inbound email (v2)]

    [Object storage] <-- images, exports
```

Why server + client: multi-user (shared library, graph, review) and central storage, backup, always-on workers.
Open: offline mode and local cache in the client.
Technology: not decided (R-4). Pseudo code below is for readability only.

### 5.2 Connector interface

```ts
interface SourceConnector {
  type: "youtube" | "rss" | "substack" | "medium" | "hackernews" | "webpage" | "podcast" | "newsletter";
  canHandle(input: string): boolean;
  resolve(input: string): Promise<ResolvedSource>;
  analyze(src: ResolvedSource): Promise<SourceAnalysis>;
  backfill(src: ResolvedSource, mode: BackfillMode): AsyncIterable<ItemRef>;
  poll(src: ResolvedSource, state: PollState): Promise<{ items: ItemRef[]; state: PollState }>;
  fetch(item: ItemRef): Promise<RawContent>;
}
interface TranscriptProvider { /* YouTube; options in R-1; fallback chain */ }
```

### 5.3 Content pipeline
1. Fetch raw content (connector).
2. Full-text extraction if truncated.
3. Clean, convert to markdown.
4. Images to object storage, URLs rewritten.
5. Dedupe (canonical URL, content hash).
6. Store, index for search, compute embeddings.
7. Extraction (jobs doc S5).
8. Entity resolution and graph update (jobs doc S6).

System jobs, triggers, retries: jobs doc section 4.
Politeness: per-host rate limits, `robots.txt` respected for extraction and crawling, clear User-Agent.

### 5.4 Technology options (undecided, input for R-4)

| Area | Options |
|---|---|
| Server language | TypeScript, Python, Go |
| Mac client | Swift / SwiftUI, Tauri, Electron |
| Database | Postgres (+ extensions), SQLite (single server), others |
| Graph storage | relational node / edge tables, Apache AGE, Neo4j, Memgraph, Kuzu |
| Vector search | pgvector, separate vector DB |
| Queue + scheduler | DB-based, Redis-based, managed (Inngest, Temporal) |
| Auth | managed (Clerk, WorkOS, Supabase), self-hosted, company IdP |
| Web search (discovery) | Brave, Exa, Tavily, Serper |
| Full-text extraction | Readability, Defuddle, Jina Reader, Firecrawl |
| Object storage | R2, S3, self-hosted |
| Hosting | EU cloud (Hetzner, Fly, AWS eu-central), single server |

Criteria: multi-user, backup, graph queries to depth 3 at target scale, team skills, EU hosting, operating cost.

### 5.5 Data model (logical)

```
-- users and ops
users(id, email, name, role, created_at)                        -- role: admin | member
api_keys(id, name, key_hash, created_by, last_used_at, revoked_at)   -- v2
audit_log(id, user_id, action, target_type, target_id, before, after, at)
settings(key, value)                                            -- cost limit, thresholds

-- sources and items
sources(id, type, canonical_ref, input, title, url, filters, backfill_mode,
        sync_enabled, poll_interval_s, poll_state, status, created_by, deleted_at)
source_analyses(id, source_id, result, created_at)
batches(id, created_by, input_lines, created_at)                -- bulk add
items(id, type, external_id, canonical_url, title, published_at, language,
      state, paywalled, content_hash, meta, deleted_at)
      -- type: video | article | hn_story | hn_comments | podcast_episode | web_page | newsletter_issue
source_items(source_id | batch_id, item_id, added_at)
item_content(id, item_id, version, kind, markdown, segments, method, fetched_at)
      -- kind: transcript | fulltext | feed_excerpt | email; segments only with timestamps
item_relations(from_item_id, to_item_id, relation)              -- story > article, story > comments
assets(id, item_id, storage_key, source_url, width, height, alt, bytes)
item_state_log(item_id, state, error_code, at)
fetch_attempts(id, item_id, provider, attempt, error_code, at)
scheduled_tasks(id, target_id, task, run_at)                    -- e.g. HN comments at +7 d

-- extraction
extractions(id, item_id, version, model, prompt_version, result, cost, created_at)
insights(id, item_id, extraction_id, kind, text, action, evidence_quote, timestamp_s, actionability)
      -- kind: core | insight | hypothesis | process | claim; action only on core
embeddings(target_type, target_id, model, vector)               -- insights, entities
tags(id, name);  item_tags(item_id, tag_id)
collections(id, name, created_by);  collection_insights(collection_id, insight_id, added_by)
templates(id, name, prompt, model, target_type, created_by)
template_runs(id, template_id, item_ids, model, tokens_in, tokens_out, cost, output, user_id, created_at)

-- graph
entities(id, type, subtype, canonical_name, description, identifiers, status, deleted_at)
      -- type: person | org | event | product | topic
      -- org subtype: company | publication | podcast | community | other
      -- event subtype: conference | meetup | webinar | series
entity_aliases(entity_id, alias, source)
item_entities(item_id, entity_id, role, weight, confidence, extraction_id)
      -- role: author | host | guest | speaker | mentioned | about (topic)
edges(id, from_id, to_id, type, props, valid_from, valid_to, confidence, origin, status)
      -- entity to entity only; origin: extracted | derived | manual
edge_evidence(edge_id, item_id, quote, timestamp_s, extraction_id)
person_sources(entity_id, source_id)                            -- channels owned / run by the person
entity_merges(id, survivor_id, merged_id, decided_by, at, undone_at)
review_items(id, kind, risk_class, payload, undo_cost, impact, status, decided_by, decided_at)
discovery_runs(id, entity_id, input, proposals, created_at)
topic_snapshots(entity_id, window_start, window_end, topic_id, share)
reports(id, entity_id, period, version, content, created_at)    -- immutable, new version on regenerate
```

### 5.6 Graph model (v1 proposal, finalize in R-13)

Nodes: `person`, `org`, `event`, `product`, `topic`. Items are not graph nodes; they link to entities via `item_entities`.

| Edge | From > To | Origin | Notes |
|---|---|---|---|
| works_at | person > org | extracted | title, valid_from / to |
| founded, advises, invests_in | person > org | extracted | |
| spoke_at | person > event | extracted | talk item as evidence |
| organized_by | event > org | extracted | |
| part_of | event > event (series), topic > topic | extracted / manual | |
| cites, recommends | person > person, org, product | extracted | |
| co_appeared | person > person | derived | weight = shared items |

Item relations (`item_entities`): author, host, guest, speaker, mentioned, about.
A person's topic focus is derived from `topic_snapshots`, not stored as edges.
Every edge: evidence, confidence, time validity. Derived edges are recomputed, never edited.

### 5.7 API (internal, REST, JSON)

```
Sources   POST /sources {input} | GET /sources | GET /sources/{id} | PATCH /sources/{id} | DELETE /sources/{id}
          GET /sources/{id}/analysis | POST /sources/{id}/backfill {mode, n?, since?}
Batches   POST /batches {lines[]} -> preview | POST /batches/{id}/confirm | GET /batches/{id}
Items     GET /items?source=&type=&state=&q=&from=&to=&tag= | GET /items/{id}
          GET /items/{id}/content?format=&timestamps=&images= | GET /items/{id}/related
          POST /items/{id}/reextract
Insights  GET /insights?person=&topic=&kind=&from=&min_actionability= | GET /insights/clusters
Collections CRUD /collections, POST /collections/{id}/insights
People    POST /people {name, hint} -> candidates | POST /people/{id}/discover | GET /discovery/{id}
          POST /discovery/{id}/approve {selections[]}
Entities  GET /entities?type=&q= | GET /entities/{id} | PATCH /entities/{id} | POST /entities/merge | POST /merges/{id}/undo
Graph     GET /graph?start=&depth=&node_types=&edge_types=&from=&to=&min_weight= | GET /edges/{id}/evidence
Topics    GET /topics | PATCH /topics/{id} | GET /entities/{id}/topics?window=
Reports   GET /entities/{id}/reports | POST /entities/{id}/reports {period} | GET /reports/{id}
Review    GET /review?kind=&class= | POST /review/{id}/decide {decision} | POST /review/bulk
Exports   POST /exports {item_ids | source_id, format, options} | GET /exports/{id}
Templates CRUD /templates | POST /templates/{id}/run {item_ids}
Admin     GET /jobs/stats | GET/PATCH /settings | CRUD /users
```

Auth: session (client). API keys in v2. OpenAPI description published.

### 5.8 Non-functional requirements

| Area | Target |
|---|---|
| Scale (v1, to validate) | thousands of people, ~10k sources, ~100k items, ~100k edges |
| Graph query | depth ≤ 3, p90 < 1 s |
| Manual add | fetched p90 < 60 s, extracted p90 < 5 min |
| Sync | p90 < poll interval + 30 min (YouTube < 2 h, caption delay) |
| Cost | monthly cost limit (admin); estimate shown before backfill and bulk actions |
| Storage | images compressed, max size configurable |
| Security | company login, roles, audit log for every write |
| Observability | success rate per connector, extraction failure rate, queue depth, alerts |
| GDPR | EU hosting; person profiles and newsletters are personal data; objection and deletion process |

## 6. Research tasks

| ID | Task | Output | Blocks |
|---|---|---|---|
| R-1 | YouTube transcript methods (`youtubei.js`, `youtube-transcript`, `yt-dlp`, `youtube-transcript-api`, paid APIs) on 100 videos; maintenance check | provider + fallback chain | YouTube connector |
| R-2 | Blocking from cloud IPs (YouTube, Medium, Substack), proxy need and cost | block rate, cost | hosting |
| R-3 | Caption / transcript coverage: YouTube (English, Shorts, live), podcasts with transcript tag | coverage % | podcast value |
| R-4 | Architecture: server language, client, database, graph storage, vector search, queue, auth, hosting | decision record per area | all build |
| R-5 | Legal: YouTube ToS, copyright of stored full text and images, paywalls, retention, GDPR profiling of named people (legal basis, Art. 14, objection / deletion) | risk memo, go / no-go per source and for graph | v1 launch |
| R-6 | LLM provider, chunking, cost per item, cost at 100k items | cost model | budget, backfill defaults |
| R-7 | HN: search design, thresholds, comment timing (fixed 7 d vs score-based), digest schema, linked articles | HN feature spec | HN connector |
| R-8 | LinkedIn options a to d | decision record | none in v1 |
| R-9 | Full-text extraction quality on 100 URLs | method + fallback | pipeline |
| R-10 | Backfill methods per source | method per source | backfill |
| R-11 | Inbound email provider | decision record | v2 |
| R-12 | Paywalled content options | decision input | v2 |
| R-13 | Entity model + resolution: types, matching, thresholds per review class, review load | final graph schema, thresholds | graph |
| R-14 | Person discovery: search provider, identity signals, precision / recall on 50 known people | method, baseline | add person |
| R-15 | Topic model: taxonomy, weights, signals, report template | topic + report spec | topics, reports |
| R-16 | Extraction quality: schema, prompts, evidence checks, actionability on 50 items | prompt + schema v1 | extraction |

## 7. Risks

| Risk | Impact | Mitigation |
|---|---|---|
| YouTube transcript fetching against ToS | blocks, legal | R-5; provider swap; paid API |
| Endpoint changes (YouTube, Substack, Medium) | fetch breaks | provider interface, fallback chain, success-rate alerts |
| Copyright of stored content | claims (lower: internal, no redistribution) | R-5; no external publishing; removal process |
| GDPR profiling of named people | complaints, fines | R-5; evidence-only facts; objection / deletion process |
| Wrong entity matches | wrong graph and reports | identifiers, review classes, undoable merges |
| Review load at thousands of people | queue unmanageable | risk-based classes, auto-apply A / B, bulk actions |
| Extraction quality too low to act on | core value missing | R-16 before build; evidence rule; re-extraction |
| LLM cost at scale | budget overrun | R-6; cost limit; estimates before backfill |
| Extraction fails on JS-heavy or protected sites | missing text | fallback chain, store excerpt + flag |
| Podcasts without transcripts | gaps for audio-heavy people | transcript tag, YouTube mirror; external transcription (open) |

## 8. Phases

| Phase | Content |
|---|---|
| 0: research + decisions | R-4, R-5, R-13, R-16 first (block design). Then R-1, R-6, R-9, R-14, R-15. R-7, R-8, R-12 in parallel with phase 1. |
| 1: v1 | everything in 2.2 |
| 2: v2 | everything in 2.3 |

## 9. Open questions

1. Retention: keep items forever, or delete when no source references them?
2. Template output: structured JSON per template, or text only?
3. Content rule for discovered channels (jobs doc U3).
4. Reports in v1: persons only, or also companies and topics?
5. Insight clusters: whole library or per collection?
6. External transcription for podcasts without transcripts: yes / no, budget?
7. Periodic re-discovery for tracked people (e.g. monthly) to catch new appearances: yes / no?
8. Paywalled content (R-12), LinkedIn (R-8).

## 10. Assumptions

- Internal tool for own employees; all users see everything.
- Extraction (S5) runs on every item; custom template auto-run is v2.
- Images are stored, not only linked.
- HN comments fetched once at day 7.
- Conference sites and agendas come in via the Web page source; events and speakers come from extraction.
- Every graph fact needs evidence from stored content or an approved discovery result.
- Scale numbers are estimates to validate.
