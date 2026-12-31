-- 11.G1: which credit thresholds a Space has already been told about, once per plan cycle.
CREATE TABLE IF NOT EXISTS space_credit_alerts (
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  cycle_start TEXT NOT NULL,
  threshold INTEGER NOT NULL CHECK (threshold IN (50, 80, 100)),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (tenant_id, space_id, cycle_start, threshold)
);
