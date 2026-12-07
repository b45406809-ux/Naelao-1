-- Exact reversible batch identity for synthetic, disabled QA schedule fixtures.
-- Ordinary product-created jobs leave seed_batch_id NULL.
ALTER TABLE scheduled_jobs ADD COLUMN seed_batch_id TEXT;
CREATE INDEX IF NOT EXISTS idx_scheduled_jobs_seed_batch
  ON scheduled_jobs(tenant_id, space_id, seed_batch_id) WHERE seed_batch_id IS NOT NULL;
