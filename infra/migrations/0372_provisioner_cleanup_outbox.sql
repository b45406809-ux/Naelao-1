-- D21-06 (spec D21.M2.2): a rollback cleanup step that failed, kept until the provisioner's cron redelivers it.
-- One row per space, step and target, so recording the same failure twice adds nothing.
CREATE TABLE IF NOT EXISTS provisioner_cleanup_outbox (
  tenant_id       TEXT NOT NULL,
  space_id        TEXT NOT NULL,
  step            TEXT NOT NULL,
  target          TEXT NOT NULL DEFAULT '',
  attempts        INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL,
  last_error      TEXT,
  created_at      INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, space_id, step, target)
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_provisioner_cleanup_outbox_due
  ON provisioner_cleanup_outbox (next_attempt_at);

-- D19.8.4 (spec D19.M1.1): the trace of the request that produced a usage row. NULL on older rows.
ALTER TABLE usage_events ADD COLUMN trace_id TEXT;
