-- Host-funded group pools are ledger subaccounts. Every funded credit remains traceable
-- to its original host-wallet grant so unused value can return to the host at expiry.
CREATE TABLE credit_group_pools (
  pool_id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL UNIQUE,
  host_payer_id TEXT NOT NULL,
  per_caller_cap INTEGER NOT NULL CHECK (per_caller_cap > 0),
  expires_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active','returning','returned')) DEFAULT 'active',
  created_at TEXT NOT NULL,
  returned_at TEXT
);

CREATE TABLE credit_group_pool_transfers (
  transfer_id TEXT PRIMARY KEY,
  pool_id TEXT NOT NULL REFERENCES credit_group_pools(pool_id),
  credits INTEGER NOT NULL CHECK (credits > 0),
  payload_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);

ALTER TABLE credit_ledger_reservations ADD COLUMN group_id TEXT;
ALTER TABLE credit_ledger_reservations ADD COLUMN caller_id TEXT;

CREATE TRIGGER credit_group_pool_reservation_admit
BEFORE INSERT ON credit_ledger_reservations
WHEN NEW.payer_kind='group_pool'
BEGIN
  SELECT CASE WHEN NEW.group_id IS NULL OR NEW.caller_id IS NULL
    THEN RAISE(ABORT,'credit_group_pool_caller_required') END;
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM credit_group_pools p WHERE p.pool_id=NEW.payer_id AND p.group_id=NEW.group_id
      AND p.status='active' AND julianday(p.expires_at)>julianday('now')
  ) THEN RAISE(ABORT,'credit_group_pool_unavailable') END;
  SELECT CASE WHEN COALESCE((
    SELECT SUM(CASE WHEN r.status='held' AND julianday(r.expires_at)>julianday('now') THEN r.credits
                    WHEN r.status='settled' THEN COALESCE(r.actual_credits,0) ELSE 0 END)
    FROM credit_ledger_reservations r WHERE r.payer_kind='group_pool'
      AND r.payer_id=NEW.payer_id AND r.group_id=NEW.group_id AND r.caller_id=NEW.caller_id
  ),0) + NEW.credits > (
    SELECT per_caller_cap FROM credit_group_pools WHERE pool_id=NEW.payer_id AND group_id=NEW.group_id
  ) THEN RAISE(ABORT,'credit_group_pool_caller_cap') END;
END;

-- A host transfer may not consume credits already promised to active reservations.
CREATE TRIGGER credit_group_pool_transfer_preserve_holds
BEFORE INSERT ON credit_ledger
WHEN NEW.payer_kind='space_wallet' AND NEW.entry_type='pool_transfer' AND NEW.delta_credits<0
BEGIN
  SELECT CASE WHEN COALESCE((SELECT balance_credits FROM credit_ledger_buckets
    WHERE source_entry_id=NEW.related_entry_id AND payer_kind=NEW.payer_kind AND payer_id=NEW.payer_id),0) + NEW.delta_credits <
    COALESCE((SELECT SUM(a.credits) FROM credit_ledger_reservation_allocations a
      JOIN credit_ledger_reservations r USING(reservation_id)
      WHERE a.source_entry_id=NEW.related_entry_id AND r.status='held' AND julianday(r.expires_at)>julianday('now')),0)
    THEN RAISE(ABORT,'credit_bucket_reserved') END;
END;

CREATE INDEX idx_credit_group_pools_expiry ON credit_group_pools(status,expires_at,pool_id);
