-- D10.M11.3: extra credits a customer bought. One row per provider payment.
CREATE TABLE IF NOT EXISTS credit_topups (
  payment_id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  micros INTEGER NOT NULL CHECK (micros > 0),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_credit_topups_org ON credit_topups(org_id, expires_at);

-- The plan allowance in force in each month an org with top-ups made calls; use above it spends top-ups.
CREATE TABLE IF NOT EXISTS credit_plan_months (
  org_id TEXT NOT NULL,
  month TEXT NOT NULL,
  plan_micros INTEGER NOT NULL,
  PRIMARY KEY (org_id, month)
);
