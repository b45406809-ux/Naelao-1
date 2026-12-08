-- Durable idempotency and retry state for UTC day-close wallet rounding/draws.
CREATE TABLE credit_wallet_daily_draw_receipts (
  payer_kind TEXT NOT NULL CHECK (payer_kind IN ('space_wallet','group_pool','consumer_credits')),
  payer_id TEXT NOT NULL,
  utc_day TEXT NOT NULL,
  usage_count INTEGER NOT NULL CHECK (usage_count > 0),
  charge_micros INTEGER NOT NULL CHECK (charge_micros >= 0),
  wallet_debit_credits INTEGER NOT NULL CHECK (wallet_debit_credits >= 0),
  reservation_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('insufficient','settled')),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (payer_kind,payer_id,utc_day)
);
