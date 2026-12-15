-- Re-extraction keeps insights that users saved or marked used; they are marked superseded instead of deleted.
ALTER TABLE insights ADD COLUMN superseded_at timestamptz;
CREATE INDEX insights_current_idx ON insights(item_id) WHERE superseded_at IS NULL;
