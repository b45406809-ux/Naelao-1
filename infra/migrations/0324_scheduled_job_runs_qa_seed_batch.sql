ALTER TABLE scheduled_job_runs ADD COLUMN seed_batch_id TEXT;
CREATE INDEX idx_scheduled_job_runs_qa_seed_batch
  ON scheduled_job_runs(tenant_id,space_id,seed_batch_id) WHERE seed_batch_id IS NOT NULL;
