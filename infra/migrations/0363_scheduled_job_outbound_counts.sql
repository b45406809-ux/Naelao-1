-- D09.M5.3: messages a schedule has sent per UTC day, reserved before each send.
CREATE TABLE IF NOT EXISTS scheduled_job_outbound_counts (
  job_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  day INTEGER NOT NULL,
  sent INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (job_id, day)
);
