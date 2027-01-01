-- One row per approval still to be emailed to the app user who can answer it. Ids and times only: nothing of the
-- request is kept here.
CREATE TABLE IF NOT EXISTS approval_email_queue (
  approval_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  queued_at INTEGER NOT NULL,
  sent_at INTEGER,
  PRIMARY KEY (approval_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_approval_email_queue_due ON approval_email_queue (sent_at, queued_at);
CREATE INDEX IF NOT EXISTS idx_approval_email_queue_tenant ON approval_email_queue (tenant_id);
