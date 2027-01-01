-- D10.M11.3: signed-up people buy and use extra credits of their own. account '' is the organisation.
ALTER TABLE credit_topups ADD COLUMN account TEXT NOT NULL DEFAULT '';
CREATE TABLE IF NOT EXISTS credit_account_settings (
  org_id TEXT NOT NULL,
  account TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  monthly_limit_micros INTEGER NOT NULL CHECK (monthly_limit_micros >= 0),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (org_id, account)
);
INSERT OR IGNORE INTO credit_account_settings(org_id,account,enabled,monthly_limit_micros,updated_at)
  SELECT org_id,'',enabled,monthly_limit_micros,updated_at FROM credit_settings;
