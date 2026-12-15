# Jobs and Interface: Research Content Platform

Version 0.3 | 2026-12-14 | Status: Draft
Companion to `research-content-platform-spec.md` (v0.6). Technology neutral.

Changelog
- 0.3: consistency review. Lifecycle fixed (paywalled is a flag). U3 handles feeds vs single appearances; one backfill step for all sources. S6 uses review classes. Topic windows and quarterly reports aligned; historical reports on person add. Screens: Library, Collections, Settings added. Extraction schema: one evidence rule, speakers merged into entities.
- 0.2: internal tool, review policy by risk + undo cost.
- 0.1: initial jobs and screens.

---

## 1. Overview

- **User jobs (U):** what a person does in the client.
- **System jobs (S):** background work on the server.

| User job | System jobs used |
|---|---|
| U1 Bulk add URLs | S1 (sources), S3 to S6 (items) |
| U2 See source status | reads S2 to S7 |
| U3 Add person | S8, then S1, S9 (historical reports) |
| U4 Review queue | decides S6, S8, S11 proposals |
| U5 Explore person and graph | reads S6, S7 |
| U6 Topics over time and reports | reads S7, S9 |
| U7 Browse insights | reads S5 |
| U8 Browse library | reads S3, S5 |

## 2. Item lifecycle

```
discovered -> queued -> fetching -> fetched -> extracting -> extracted -> linked
                           |                       |
                           v                       v
                    no_content | blocked | failed (retries, then dead)
```

- `discovered`: from feed, backfill, bulk add, or HN search.
- `fetched`: content stored. `paywalled` is a flag; processing continues with the available part.
- `no_content`: nothing to process (no captions, no podcast transcript, empty page). Metadata kept.
- `extracted`: S5 done. `linked`: S6 done.
- Every state change logged (`item_state_log`).

## 3. User jobs

### U1 Bulk add URLs
- **Job:** "I have a list of links. Get them in fast."
- **Input:** one URL per line, any supported type (videos, channels, playlists, feeds, articles, HN stories, web pages). Optional: link to person, tags.
- **Flow:**
  1. Paste.
  2. Preview per line: detected type, title, state `new` | `duplicate in list` | `already in library` | `invalid` | `unsupported`; cost estimate for the batch.
  3. Confirm. Single items join the batch; channel / feed / playlist lines become sources and go through source analysis (U2 detail).
- **Output:** batch with progress (queued, done, failed); retry failed lines only.
- **Acceptance:** 500 lines previewed < 5 s; invalid lines never block valid ones.

### U2 See source status
- **Job:** "Is the pipeline healthy, and what are my sources producing?"
- **Sources table:** name, type, linked people, sync state (active, paused, error), last / next check, items total, new 7 d, failed, pending, posting frequency (per week, 90 d), top 3 topics (90 d).
- **Filters:** type, person, state, has errors.
- **Source detail:** frequency chart (weekly, 12 months), topic distribution (90 d, 12 months), items with state, last 20 errors. Actions: retry failed, pause / resume, backfill, re-extract, remove.
- **Dashboard tiles:** backlog per state, error rate 24 h, new insights 7 d, review queue by class, month-to-date cost vs limit.

### U3 Add person
- **Job:** "Track everything relevant a person publishes or appears in."
- **Input:** name + optional hint (role, company, URL). Example: "John Cutler, product leader and writer".
- **Flow:**
  1. **Disambiguation:** candidates with short description and evidence links; pick one or "none of these".
  2. **Discovery (S8):** proposals in three groups, each with URL, confidence, evidence, activity:
     - **Own channels** (become sources): homepage / blog, newsletter, YouTube channel, own podcast
     - **Appearances** (become single items): guest episodes, conference talks, interviews; the host channel can optionally be added as a source
     - **Profile links** (stored as identifiers only): LinkedIn, X, GitHub
  3. **Selection and backfill (one step):** check proposals; one backfill default for all new sources with per-source override; total cost estimate. Content rule: open question.
  4. **Confirm:** person created; sources and items created; S9 generates reports for the last 4 quarters once backfill is extracted.
- **Acceptance:** proposals < 2 min; every proposal has evidence; nothing ingested before confirm.

### U4 Review queue
- **Job:** "Keep the graph correct without checking everything."
- **Queue items:** possible duplicates, uncertain edges, suggested people, new topics, discovery proposals from re-discovery (if enabled).
- **Policy: by risk and cost of undoing.**

| Class | Typical actions | Undo cost | Rule | Who |
|---|---|---|---|---|
| A: cheap, local | link item to known entity, assign known topic | none | auto-apply, logged, undoable | system |
| B: medium | new entity, new topic, new `works_at` / `spoke_at` edge | recompute stats, topic shares | auto-apply above threshold, else queue | member |
| C: wide impact | merge entities, change current role, merge / rename topic | cascades to edges and reports | always review; soft merge | member |
| D: spend or irreversible | add suggested person, re-extract many items, delete | money spent, data lost | always review; cost estimate shown; soft delete 30 d | member up to cost limit, admin above |

- Undo cost = items affected + edges affected + recompute (snapshots, reports) + external spend + irreversibility. Higher undo cost needs higher confidence for auto-apply. Thresholds: R-13.
- Keep undo cheap: soft merges, audit log with before / after, derived data recomputable, reports regenerated as new version.
- **UX:** sorted by undo cost x impact; filters by class and kind; bulk actions.

### U5 Explore person and graph
- **Person profile tabs:** Overview (current role, top topics 90 d, latest core insights, activity), Sources, Content (by role), Timeline (roles, talks, publications), Network, Topics (U6), Reports.
- **Graph explorer:** start node (person, org, event, product, topic); filters: node types, edge types, time window, min weight, depth 1 to 3; every edge opens its evidence.
- **Must answer:**
  - Where does John work, since when?
  - Where did he speak, with whom?
  - Who does he appear with or cite most?
  - Which orgs and events connect two people?

### U6 Topics over time and reports
- **Job:** "What is John focused on now, and how has that changed?"
- **View:**
  - **Now:** rolling 90 days, computed live (S7).
  - **History:** stored quarterly reports: previous quarter, same quarter last year, any two compared.
  - Signals: rising, falling, new, dropped.
- Live topic views also for orgs, events, sources and the whole library; stored reports for persons in v1 (others: open question).

### U7 Browse insights
- **Job:** "Give me what I can act on, not more reading."
- **Insight card:** core insight, core action, source, people, date, topics.
- **Filters:** person, topic, kind (core, insight, hypothesis, process, claim), date, actionability.
- **Actions:** add to collection, export, mark used.
- **Clusters:** similar insights across items ("6 people say X").

### U8 Browse library
- **Job:** "Find and read any item."
- **List:** all items; filters: source, type, person, state, date, tags; full-text search.
- **Item view:** insight card on top, then hypotheses, processes, claims, quotes, entities, then full text / transcript with timestamps (links into the video). HN: story, linked article, digest, raw comments.
- **Actions:** tag, re-extract, run template, export.

## 4. System jobs

| ID | Job | Trigger | Output |
|---|---|---|---|
| S1 | Resolve + analyze source | source added | resolved source, analysis |
| S2 | Poll source | schedule per source | new item refs |
| S3 | Fetch item | item discovered | content, images |
| S4 | Compute stats | after S3; nightly | posting frequency, counts |
| S5 | Extract | item fetched | extraction record |
| S6 | Resolve entities + update graph | after S5 | entities, edges, review items |
| S7 | Topic aggregation | after S6; nightly | topic shares (live 90 d) |
| S8 | Discover person channels | U3; re-discovery (if enabled) | proposals with evidence |
| S9 | Quarterly report | quarter end; on demand; after U3 backfill | stored report |
| S10 | HN comments digest | story + 7 d | comments, digest |
| S11 | Suggest people | nightly | suggested people (class D) |
| S12 | Template run | user | template output |

### S2 Poll source
- Default intervals: YouTube 30 min, Blog / RSS / Substack / Medium / Podcast 60 min, HN search 30 min, HN front page 15 min, Web page only if scheduled.
- Conditional requests, jitter; new refs deduped, then S3.
- After N consecutive failures: source state `error`, visible in U2.

### S3 Fetch item
- Connector `fetch`, then content pipeline (spec 5.3).
- YouTube captions retry: 15 min, 1 h, 6 h, 24 h, then `no_content`.
- Errors: blocked / rate limited (rotate provider, backoff), disabled or unavailable (no retry).

### S5 Extract
Schema per item:

```
core_insight:  one sentence                              (required)
core_action:   one sentence, imperative                  (required)
summary:       max 5 sentences
insights[]:    {text, evidence_quote, timestamp?, actionability 1-5}
hypotheses[]:  {statement, evidence_quote, how_to_test}
processes[]:   {name, steps[], when_to_use, evidence_quote}
claims[]:      {text, type: fact | opinion | prediction, evidence_quote}
quotes[]:      {text, speaker, timestamp?}
entities[]:    {name, type: person | org | event | product, subtype?, role: author | host | guest | speaker | mentioned, evidence_quote}
relations[]:   {subject, predicate, object, evidence_quote, confidence}
topics[]:      {label, weight}
```

- Evidence rule: every insight, hypothesis, process, claim, entity and relation needs an evidence quote from the content; without it, it is dropped.
- Versioned (prompt, model, time); cost stored; re-run per item or source.

### S6 Resolve entities and update graph
1. Match to existing entities: alias, normalized name, identifiers (homepage, handles, Wikidata ID), context (org, topic, co-occurring people).
2. Classify each change by review class (U4) and confidence; apply or queue.
3. Write `item_entities` and edges with evidence, confidence, validity.
4. Recompute derived edges (co-appearance) for affected people.

### S8 Discover person channels
1. Web search with name + hint.
2. Fetch candidates; check identity signals (name on page, cross-links between own channels, bio match).
3. Classify: own channel | appearance | profile link.
4. Score, attach evidence, return proposals. No ingestion before confirm.

### S9 Quarterly report
- For every tracked person at quarter end; on demand; for the last 4 quarters after a person is added.
- Stored immutable; regenerated as a new version if content for that quarter changes (e.g. late backfill).
- Content: top topics with share and delta (vs previous quarter, vs same quarter last year); new and dropped topics; top 5 core insights; appearances and new connections; role changes; output volume and frequency; evidence links for every statement.

### S11 Suggest people
- People mentioned or co-appearing often, not yet tracked; ranked by frequency and link to tracked people; added to review as class D (adding triggers spend).

## 5. Topic model (proposal, tune in R-15)

- **Tagging:** S5 assigns free-text topics per item.
- **Normalization:** mapped to one shared taxonomy (topic entity + aliases + parent via `part_of`); unknown topics go to review (class B).
- **Weight per person:** own content 1.0, guest / speaker 0.7, mentioned 0.2, multiplied by topic weight in the item.
- **Windows:** live rolling 90 d (S7); quarterly snapshots and reports (S9).
- **Signals:** rising / falling = share change above threshold vs previous quarter; new = absent in prior 4 quarters.

## 6. Screens (Mac client)

| # | Screen | Main content | Jobs |
|---|---|---|---|
| 1 | Dashboard | backlog, errors, new insights, review by class, cost vs limit | U2, U4, U7 |
| 2 | Insights | card list, filters, clusters | U7 |
| 3 | Collections | saved insights per collection | U7 |
| 4 | Library | item list, filters, search | U8 |
| 5 | Item detail | insight card, extraction, full text / transcript | U8 |
| 6 | People | name, role, org, sources, items 90 d, top topics, last activity | U5 |
| 7 | Add person (wizard) | input, disambiguation, proposals + backfill, confirm | U3 |
| 8 | Person profile | overview, sources, content, timeline, network, topics, reports | U5, U6 |
| 9 | Graph explorer | canvas, filters, time slider, evidence panel | U5 |
| 10 | Topics | taxonomy management, topic page with trend and people | U6 |
| 11 | Reports | reports per person, compare view | U6 |
| 12 | Sources | status table, filters, bulk actions | U2 |
| 13 | Source detail | charts, items, errors, actions | U2 |
| 14 | Bulk add (sheet) | text area, preview, cost, confirm | U1 |
| 15 | Review queue | items by class and kind, bulk actions | U4 |
| 16 | Settings | users, cost limit, thresholds, poll intervals; jobs monitor (admin) | admin |

Sidebar: Dashboard, Insights, Collections, Library, People, Graph, Topics, Reports, Sources, Review (badge), Settings. Bulk add and Add person as global actions.

## 7. Open questions

See spec section 9 (single list).

## 8. Assumptions

- Core insight + core action are required for every extracted item.
- Appearances on channels not tracked come in as single items, not sources.
- Suggested people are class D.
- All users see everything.
