-- 11.G2: asynchronous data export jobs and account deletion with a 30-day grace period.
CREATE TABLE IF NOT EXISTS data_export_jobs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  product_space_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  end_user_id TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('user','space')),
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','ready','failed','expired')),
  attempts INTEGER NOT NULL DEFAULT 0,
  lease_until TEXT,
  r2_key TEXT,
  size_bytes INTEGER,
  created_at TEXT NOT NULL,
  completed_at TEXT,
  expires_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_data_export_jobs_requester ON data_export_jobs (tenant_id, end_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_data_export_jobs_status ON data_export_jobs (status, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_data_export_jobs_open ON data_export_jobs (space_id, end_user_id, scope)
  WHERE status IN ('queued','running');

CREATE TABLE IF NOT EXISTS account_deletions (
  product_space_id TEXT NOT NULL,
  end_user_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('scheduled','running','cancelled','completed')),
  requested_at TEXT NOT NULL,
  execute_after TEXT NOT NULL,
  next_attempt_at TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  completed_at TEXT,
  PRIMARY KEY (product_space_id, end_user_id)
);
CREATE INDEX IF NOT EXISTS idx_account_deletions_due ON account_deletions (status, execute_after);
