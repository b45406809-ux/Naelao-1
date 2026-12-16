-- D18.8.2: per-kind notification preferences. The earlier 0349 definition never took effect because 0317 had
-- already created notification_preferences with a different shape, so kind preferences get their own table.
CREATE TABLE IF NOT EXISTS notification_kind_preferences (
  tenant_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  channels_json TEXT NOT NULL,
  muted_until TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, owner_id, kind)
);
