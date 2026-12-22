-- D14.M1.4 / D14-14: typed limits on what bots may spend and send, with one row per change.
CREATE TABLE IF NOT EXISTS space_action_limits (
  space_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  limits_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS space_action_limit_revisions (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  limits_json TEXT NOT NULL,
  direction TEXT NOT NULL,
  actor_user_id TEXT NOT NULL,
  source_message_id TEXT,
  confirmed_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_space_action_limit_revisions ON space_action_limit_revisions (tenant_id, space_id, created_at);
-- One row per message let through, so a retried step is not counted twice.
CREATE TABLE IF NOT EXISTS space_message_counts (
  space_id TEXT NOT NULL,
  day TEXT NOT NULL,
  action_key TEXT NOT NULL,
  PRIMARY KEY (space_id, day, action_key)
);
