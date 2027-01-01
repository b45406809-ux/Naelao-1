-- D10.M11.3: bought credits are extra usage only, off until the owner turns them on with a monthly limit.
CREATE TABLE IF NOT EXISTS credit_settings (
  org_id TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  monthly_limit_micros INTEGER NOT NULL CHECK (monthly_limit_micros >= 0),
  updated_at TEXT NOT NULL
);
-- The part of a use that bought credits paid for, past the plan's window.
ALTER TABLE usage_events ADD COLUMN credit_micros INTEGER;
-- What is left of a purchase. NULL means nothing has been taken from it.
ALTER TABLE credit_topups ADD COLUMN remaining_micros INTEGER;
