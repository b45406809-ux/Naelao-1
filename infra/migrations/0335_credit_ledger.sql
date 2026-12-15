-- Append-only integer credit ledger. The snapshot is maintained by triggers so the balance
-- lookup stays constant-time while every monetary event remains replayable from the ledger.
CREATE TABLE IF NOT EXISTS credit_ledger (
  id TEXT PRIMARY KEY,
  payer_kind TEXT NOT NULL CHECK (payer_kind IN ('space_wallet','group_pool','consumer_credits')),
  payer_id TEXT NOT NULL,
  entry_type TEXT NOT NULL CHECK (entry_type IN ('grant','debit','refund','adjustment','pool_transfer')),
  delta_credits INTEGER NOT NULL CHECK (delta_credits != 0),
  usage_event_id TEXT,
  idempotency_key TEXT NOT NULL,
  related_entry_id TEXT,
  overdraft_allowed INTEGER NOT NULL DEFAULT 0 CHECK (overdraft_allowed IN (0,1)),
  expires_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK ((entry_type IN ('grant','refund') AND delta_credits > 0)
      OR (entry_type='debit' AND delta_credits < 0)
      OR entry_type IN ('adjustment','pool_transfer'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_credit_ledger_idempotency
  ON credit_ledger(payer_kind,payer_id,idempotency_key);
CREATE INDEX IF NOT EXISTS idx_credit_ledger_payer_created
  ON credit_ledger(payer_kind,payer_id,created_at,id);
CREATE INDEX IF NOT EXISTS idx_credit_ledger_usage_event
  ON credit_ledger(usage_event_id) WHERE usage_event_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS credit_ledger_snapshots (
  payer_kind TEXT NOT NULL,
  payer_id TEXT NOT NULL,
  balance_credits INTEGER NOT NULL DEFAULT 0,
  last_entry_id TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (payer_kind,payer_id)
);

CREATE TRIGGER IF NOT EXISTS credit_ledger_prevent_overdraft
BEFORE INSERT ON credit_ledger
WHEN NEW.overdraft_allowed=0 AND NEW.delta_credits < 0
BEGIN
  SELECT CASE WHEN COALESCE((SELECT balance_credits FROM credit_ledger_snapshots
    WHERE payer_kind=NEW.payer_kind AND payer_id=NEW.payer_id),0) + NEW.delta_credits < 0
    THEN RAISE(ABORT,'credit_balance_insufficient') END;
END;

CREATE TRIGGER IF NOT EXISTS credit_ledger_update_snapshot
AFTER INSERT ON credit_ledger
BEGIN
  INSERT INTO credit_ledger_snapshots(payer_kind,payer_id,balance_credits,last_entry_id,updated_at)
  VALUES(NEW.payer_kind,NEW.payer_id,NEW.delta_credits,NEW.id,NEW.created_at)
  ON CONFLICT(payer_kind,payer_id) DO UPDATE SET
    balance_credits=credit_ledger_snapshots.balance_credits+NEW.delta_credits,
    last_entry_id=NEW.id,
    updated_at=NEW.created_at;
END;

CREATE TRIGGER IF NOT EXISTS credit_ledger_no_update
BEFORE UPDATE ON credit_ledger
BEGIN
  SELECT RAISE(ABORT,'credit_ledger_append_only');
END;
CREATE TRIGGER IF NOT EXISTS credit_ledger_no_delete
BEFORE DELETE ON credit_ledger
BEGIN
  SELECT RAISE(ABORT,'credit_ledger_append_only');
END;
