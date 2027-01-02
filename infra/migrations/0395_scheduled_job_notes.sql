-- A short Markdown note each schedule keeps between its runs. The last 20 versions are kept.
CREATE TABLE IF NOT EXISTS scheduled_job_notes (
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  job_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  text TEXT NOT NULL,
  author TEXT NOT NULL CHECK (author IN ('bot', 'person')),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (job_id, version)
);
CREATE INDEX IF NOT EXISTS idx_scheduled_job_notes_space ON scheduled_job_notes (tenant_id, space_id);
