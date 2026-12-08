-- Canonical wallet consumption facts stay at micro-USD precision. Integer wallet credit
-- debits are derived from the per-payer daily aggregate at day close, never per usage event.
CREATE TABLE credit_wallet_usage_ledger (
  id TEXT PRIMARY KEY,
  usage_event_id TEXT NOT NULL UNIQUE,
  payer_kind TEXT NOT NULL CHECK (payer_kind IN ('space_wallet','group_pool','consumer_credits')),
  payer_id TEXT NOT NULL,
  charge_micros INTEGER NOT NULL CHECK (charge_micros >= 0),
  provider_cost_micros INTEGER CHECK (provider_cost_micros IS NULL OR provider_cost_micros >= 0),
  recorded_at TEXT NOT NULL
);

CREATE INDEX idx_credit_wallet_usage_ledger_payer_day
  ON credit_wallet_usage_ledger(payer_kind,payer_id,recorded_at);

CREATE TRIGGER credit_wallet_usage_ledger_no_update
BEFORE UPDATE ON credit_wallet_usage_ledger
BEGIN
  SELECT RAISE(ABORT,'credit_wallet_usage_ledger_append_only');
END;

CREATE TRIGGER credit_wallet_usage_ledger_no_delete
BEFORE DELETE ON credit_wallet_usage_ledger
BEGIN
  SELECT RAISE(ABORT,'credit_wallet_usage_ledger_append_only');
END;
