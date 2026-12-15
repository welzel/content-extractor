-- Stage 1 schema. Logical model: docs/specs/research-content-platform-spec.md 5.5
CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE users (
  id serial PRIMARY KEY,
  email text UNIQUE NOT NULL,
  name text NOT NULL,
  role text NOT NULL DEFAULT 'member' CHECK (role IN ('admin','member')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE settings (key text PRIMARY KEY, value jsonb NOT NULL);

CREATE TABLE audit_log (
  id bigserial PRIMARY KEY,
  user_id int REFERENCES users(id),
  action text NOT NULL,
  target_type text NOT NULL,
  target_id text,
  before jsonb,
  after jsonb,
  at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sources (
  id serial PRIMARY KEY,
  type text NOT NULL,                 -- youtube_channel | youtube_playlist | rss
  platform text NOT NULL,             -- youtube | blog | substack | medium
  canonical_ref text NOT NULL,        -- channel id, playlist id, feed url
  input text NOT NULL,
  title text,
  url text,
  filters jsonb NOT NULL DEFAULT '{}',
  backfill_mode jsonb,
  sync_enabled boolean NOT NULL DEFAULT true,
  poll_interval_s int NOT NULL DEFAULT 3600,
  poll_state jsonb NOT NULL DEFAULT '{}',
  last_polled_at timestamptz,
  next_poll_at timestamptz,
  consecutive_failures int NOT NULL DEFAULT 0,
  last_error text,
  status text NOT NULL DEFAULT 'resolving',  -- resolving | awaiting_backfill | active | paused | error
  created_by int REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE UNIQUE INDEX sources_ref_uniq ON sources(type, canonical_ref) WHERE deleted_at IS NULL;

CREATE TABLE source_analyses (
  id serial PRIMARY KEY,
  source_id int NOT NULL REFERENCES sources(id),
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE batches (
  id serial PRIMARY KEY,
  created_by int REFERENCES users(id),
  lines jsonb NOT NULL,               -- [{input, kind, status, ref, error}]
  status text NOT NULL DEFAULT 'preview',   -- preview | confirmed
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE items (
  id serial PRIMARY KEY,
  type text NOT NULL,                 -- video | article
  platform text NOT NULL,
  external_id text NOT NULL,          -- video id or canonical url
  canonical_url text NOT NULL,
  title text,
  author text,
  published_at timestamptz,
  language text,
  state text NOT NULL DEFAULT 'discovered',
  paywalled boolean NOT NULL DEFAULT false,
  content_hash text,
  meta jsonb NOT NULL DEFAULT '{}',
  attempts int NOT NULL DEFAULT 0,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  search tsvector
);
CREATE UNIQUE INDEX items_ext_uniq ON items(type, external_id);
CREATE INDEX items_state_idx ON items(state);
CREATE INDEX items_pub_idx ON items(published_at DESC);
CREATE INDEX items_search_idx ON items USING gin(search);

CREATE TABLE source_items (
  source_id int REFERENCES sources(id),
  batch_id int REFERENCES batches(id),
  item_id int NOT NULL REFERENCES items(id),
  added_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX source_items_uniq ON source_items(coalesce(source_id,0), coalesce(batch_id,0), item_id);
CREATE INDEX source_items_item_idx ON source_items(item_id);

CREATE TABLE item_content (
  id serial PRIMARY KEY,
  item_id int NOT NULL REFERENCES items(id),
  version int NOT NULL DEFAULT 1,
  kind text NOT NULL,                 -- transcript | fulltext | feed_excerpt
  markdown text NOT NULL,
  segments jsonb,                     -- [{start, dur, text}] for transcripts
  method text NOT NULL,
  fetched_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (item_id, version)
);

CREATE TABLE item_relations (
  from_item_id int NOT NULL REFERENCES items(id),
  to_item_id int NOT NULL REFERENCES items(id),
  relation text NOT NULL,
  PRIMARY KEY (from_item_id, to_item_id, relation)
);

CREATE TABLE assets (
  id serial PRIMARY KEY,
  item_id int NOT NULL REFERENCES items(id),
  storage_key text NOT NULL,
  source_url text NOT NULL,
  bytes int,
  alt text
);

CREATE TABLE item_state_log (
  id bigserial PRIMARY KEY,
  item_id int NOT NULL REFERENCES items(id),
  state text NOT NULL,
  error_code text,
  detail text,
  at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE fetch_attempts (
  id bigserial PRIMARY KEY,
  item_id int NOT NULL REFERENCES items(id),
  provider text NOT NULL,
  ok boolean NOT NULL,
  error_code text,
  at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE jobs (
  id bigserial PRIMARY KEY,
  kind text NOT NULL,
  payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'queued',   -- queued | running | done | failed | dead
  attempts int NOT NULL DEFAULT 0,
  max_attempts int NOT NULL DEFAULT 5,
  run_at timestamptz NOT NULL DEFAULT now(),
  locked_at timestamptz,
  last_error text,
  dedupe_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE INDEX jobs_claim_idx ON jobs(status, run_at);
CREATE UNIQUE INDEX jobs_dedupe_idx ON jobs(dedupe_key) WHERE dedupe_key IS NOT NULL AND status IN ('queued','running');

CREATE TABLE extractions (
  id serial PRIMARY KEY,
  item_id int NOT NULL REFERENCES items(id),
  version int NOT NULL,
  model text NOT NULL,
  prompt_version text NOT NULL,
  result jsonb NOT NULL,
  dropped jsonb NOT NULL DEFAULT '[]',   -- records dropped by the evidence rule
  cost_usd numeric(10,6) NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (item_id, version)
);

CREATE TABLE insights (
  id serial PRIMARY KEY,
  item_id int NOT NULL REFERENCES items(id),
  extraction_id int NOT NULL REFERENCES extractions(id),
  kind text NOT NULL,                 -- core | insight | hypothesis | process | claim
  text text NOT NULL,
  action text,
  detail jsonb NOT NULL DEFAULT '{}',
  evidence_quote text,
  timestamp_s int,
  actionability int,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  search tsvector
);
CREATE INDEX insights_item_idx ON insights(item_id);
CREATE INDEX insights_search_idx ON insights USING gin(search);

CREATE TABLE item_topics (
  item_id int NOT NULL REFERENCES items(id),
  label text NOT NULL,
  weight real NOT NULL,
  extraction_id int NOT NULL REFERENCES extractions(id),
  PRIMARY KEY (item_id, label)
);

CREATE TABLE embeddings (
  target_type text NOT NULL,
  target_id int NOT NULL,
  model text NOT NULL,
  vector vector,
  PRIMARY KEY (target_type, target_id)
);

CREATE TABLE tags (id serial PRIMARY KEY, name text UNIQUE NOT NULL);
CREATE TABLE item_tags (item_id int REFERENCES items(id), tag_id int REFERENCES tags(id), PRIMARY KEY (item_id, tag_id));

CREATE TABLE collections (id serial PRIMARY KEY, name text NOT NULL, created_by int REFERENCES users(id), created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE collection_insights (
  collection_id int REFERENCES collections(id),
  insight_id int REFERENCES insights(id),
  added_by int REFERENCES users(id),
  added_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (collection_id, insight_id)
);

-- every paid external call, for the monthly cost limit
CREATE TABLE usage_ledger (
  id bigserial PRIMARY KEY,
  service text NOT NULL,              -- openrouter | transcript_api | web_search
  model text,
  purpose text NOT NULL,
  tokens_in int,
  tokens_out int,
  cost_usd numeric(10,6) NOT NULL,
  ref text,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX usage_ledger_at_idx ON usage_ledger(at);

