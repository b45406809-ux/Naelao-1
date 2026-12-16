-- D18.8.2: per-user and per-Space notification preferences. owner_id is a user id,
-- or 'space:<space_id>' for a Space default.
CREATE TABLE IF NOT EXISTS notification_preferences (
  tenant_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  channels_json TEXT NOT NULL,
  muted_until TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, owner_id, kind)
);
