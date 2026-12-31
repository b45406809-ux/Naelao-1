-- 11.G5: public status page and incident banner.
-- One row per synthetic check per day, so the status page reads a few hundred rows, not every probe.
CREATE TABLE IF NOT EXISTS synthetic_daily (
  check_name TEXT NOT NULL,
  day TEXT NOT NULL,
  total INTEGER NOT NULL,
  ok INTEGER NOT NULL,
  last_success INTEGER NOT NULL CHECK (last_success IN (0, 1)),
  last_at TEXT NOT NULL,
  PRIMARY KEY (check_name, day)
);

CREATE TABLE IF NOT EXISTS status_incidents (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('minor', 'major', 'maintenance')),
  state TEXT NOT NULL CHECK (state IN ('investigating', 'identified', 'monitoring', 'resolved')),
  components_json TEXT NOT NULL,
  started_at TEXT NOT NULL,
  resolved_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_status_incidents_state ON status_incidents (state, resolved_at);

CREATE TABLE IF NOT EXISTS status_incident_updates (
  id TEXT PRIMARY KEY,
  incident_id TEXT NOT NULL REFERENCES status_incidents (id),
  state TEXT NOT NULL CHECK (state IN ('investigating', 'identified', 'monitoring', 'resolved')),
  message TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_status_incident_updates_incident ON status_incident_updates (incident_id, created_at);
