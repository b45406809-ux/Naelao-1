-- D10.M11.2: when each account's 5-hour window opened, and the date its weeks are anchored to.
-- `account` is a product's signed-up person, or '' for the organisation's own use.
CREATE TABLE IF NOT EXISTS account_usage_windows (
  org_id TEXT NOT NULL,
  account TEXT NOT NULL,
  anchor_at TEXT NOT NULL,
  five_started_at TEXT,
  PRIMARY KEY (org_id, account)
);
