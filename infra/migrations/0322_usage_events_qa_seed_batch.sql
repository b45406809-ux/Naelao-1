-- Retain an exact reversible batch boundary for synthetic QA usage rows only.
-- Ordinary product usage events leave seed_batch_id NULL.
ALTER TABLE usage_events ADD COLUMN seed_batch_id TEXT;
CREATE INDEX IF NOT EXISTS idx_usage_events_seed_batch
  ON usage_events(org_id, seed_batch_id) WHERE seed_batch_id IS NOT NULL;
