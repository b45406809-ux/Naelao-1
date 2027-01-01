-- D21.7 / 11.G5: Spaces whose admins asked to be told about status incidents (in the app only). Additive only.
CREATE TABLE IF NOT EXISTS space_incident_subscriptions (
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (tenant_id, space_id)
);
