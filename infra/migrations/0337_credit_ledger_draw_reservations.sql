ALTER TABLE credit_ledger ADD COLUMN source_kind TEXT
  CHECK (source_kind IS NULL OR source_kind IN ('plan','topup'));

CREATE TABLE credit_ledger_buckets (
  source_entry_id TEXT PRIMARY KEY,
  payer_kind TEXT NOT NULL,
  payer_id TEXT NOT NULL,
  source_kind TEXT NOT NULL CHECK (source_kind IN ('plan','topup')),
  expires_at TEXT,
  balance_credits INTEGER NOT NULL CHECK (balance_credits >= 0),
  created_at TEXT NOT NULL
);
CREATE INDEX idx_credit_ledger_buckets_draw_order
  ON credit_ledger_buckets(payer_kind,payer_id,source_kind,expires_at,source_entry_id);

CREATE TABLE credit_ledger_reservations (
  reservation_id TEXT PRIMARY KEY,
  payer_kind TEXT NOT NULL,
  payer_id TEXT NOT NULL,
  credits INTEGER NOT NULL CHECK (credits > 0),
  actual_credits INTEGER CHECK (actual_credits IS NULL OR actual_credits BETWEEN 0 AND credits),
  status TEXT NOT NULL CHECK (status IN ('held','settled','released','expired')),
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_credit_ledger_reservations_live
  ON credit_ledger_reservations(payer_kind,payer_id,status,expires_at);

CREATE TABLE credit_ledger_reservation_allocations (
  reservation_id TEXT NOT NULL REFERENCES credit_ledger_reservations(reservation_id),
  position INTEGER NOT NULL,
  source_entry_id TEXT NOT NULL REFERENCES credit_ledger_buckets(source_entry_id),
  credits INTEGER NOT NULL CHECK (credits > 0),
  PRIMARY KEY(reservation_id,position)
);
CREATE INDEX idx_credit_ledger_allocations_source
  ON credit_ledger_reservation_allocations(source_entry_id,reservation_id);

CREATE TRIGGER credit_ledger_bucket_entry_validate
BEFORE INSERT ON credit_ledger
BEGIN
  SELECT CASE WHEN NEW.entry_type='grant' AND (NEW.delta_credits<=0 OR NEW.source_kind IS NULL)
    THEN RAISE(ABORT,'credit_ledger_source_required') END;
  SELECT CASE WHEN NEW.entry_type IN ('debit','refund') AND NEW.related_entry_id IS NULL
      AND NOT (NEW.entry_type='debit' AND NEW.overdraft_allowed=1)
    THEN RAISE(ABORT,'credit_ledger_source_required') END;
  SELECT CASE WHEN NEW.entry_type IN ('debit','refund') AND NEW.related_entry_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM credit_ledger_buckets WHERE source_entry_id=NEW.related_entry_id
      AND payer_kind=NEW.payer_kind AND payer_id=NEW.payer_id)
    THEN RAISE(ABORT,'credit_ledger_source_not_found') END;
  SELECT CASE WHEN NEW.entry_type IN ('adjustment','pool_transfer') AND NEW.delta_credits>0 AND NEW.source_kind IS NULL
    THEN RAISE(ABORT,'credit_ledger_source_required') END;
  SELECT CASE WHEN NEW.entry_type IN ('adjustment','pool_transfer') AND NEW.delta_credits<0 AND NEW.related_entry_id IS NULL
    THEN RAISE(ABORT,'credit_ledger_source_required') END;
  SELECT CASE WHEN NEW.entry_type IN ('debit','adjustment','pool_transfer') AND NEW.delta_credits<0
    AND (NEW.overdraft_allowed=0 OR NEW.related_entry_id IS NOT NULL) AND
    (SELECT balance_credits FROM credit_ledger_buckets WHERE source_entry_id=NEW.related_entry_id) + NEW.delta_credits < 0
    THEN RAISE(ABORT,'credit_bucket_insufficient') END;
END;

CREATE TRIGGER credit_ledger_bucket_update
AFTER INSERT ON credit_ledger
BEGIN
  INSERT INTO credit_ledger_buckets(source_entry_id,payer_kind,payer_id,source_kind,expires_at,balance_credits,created_at)
    SELECT NEW.id,NEW.payer_kind,NEW.payer_id,NEW.source_kind,NEW.expires_at,NEW.delta_credits,NEW.created_at
    WHERE NEW.delta_credits>0 AND NEW.source_kind IS NOT NULL AND NEW.entry_type IN ('grant','adjustment','pool_transfer');
  UPDATE credit_ledger_buckets SET balance_credits=balance_credits+NEW.delta_credits
    WHERE NEW.delta_credits<0 AND source_entry_id=NEW.related_entry_id;
  UPDATE credit_ledger_buckets SET balance_credits=balance_credits+NEW.delta_credits
    WHERE NEW.entry_type='refund' AND source_entry_id=NEW.related_entry_id;
END;

CREATE TRIGGER credit_ledger_reservation_admit
BEFORE INSERT ON credit_ledger_reservations
BEGIN
  SELECT CASE WHEN NEW.credits > COALESCE((
    SELECT SUM(b.balance_credits - COALESCE(h.held_credits,0))
    FROM credit_ledger_buckets b
    LEFT JOIN (SELECT a.source_entry_id,SUM(a.credits) AS held_credits
      FROM credit_ledger_reservation_allocations a JOIN credit_ledger_reservations r USING(reservation_id)
      WHERE r.status='held' AND julianday(r.expires_at)>julianday('now') GROUP BY a.source_entry_id) h
      ON h.source_entry_id=b.source_entry_id
    WHERE b.payer_kind=NEW.payer_kind AND b.payer_id=NEW.payer_id
      AND (b.expires_at IS NULL OR julianday(b.expires_at)>julianday('now'))
  ),0) THEN RAISE(ABORT,'credit_balance_insufficient') END;
END;

CREATE TRIGGER credit_ledger_reservation_allocate
AFTER INSERT ON credit_ledger_reservations
BEGIN
  INSERT INTO credit_ledger_reservation_allocations(reservation_id,position,source_entry_id,credits)
  SELECT NEW.reservation_id,ROW_NUMBER() OVER (ORDER BY source_kind_order,expires_at,source_entry_id),source_entry_id,
    MIN(available,NEW.credits-(cumulative-available))
  FROM (
    SELECT b.source_entry_id,b.expires_at,
      CASE b.source_kind WHEN 'plan' THEN 0 ELSE 1 END AS source_kind_order,
      b.balance_credits-COALESCE(h.held_credits,0) AS available,
      SUM(b.balance_credits-COALESCE(h.held_credits,0)) OVER (
        ORDER BY CASE b.source_kind WHEN 'plan' THEN 0 ELSE 1 END,b.expires_at,b.source_entry_id
        ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS cumulative
    FROM credit_ledger_buckets b
    LEFT JOIN (SELECT a.source_entry_id,SUM(a.credits) AS held_credits
      FROM credit_ledger_reservation_allocations a JOIN credit_ledger_reservations r USING(reservation_id)
      WHERE r.status='held' AND julianday(r.expires_at)>julianday('now') GROUP BY a.source_entry_id) h
      ON h.source_entry_id=b.source_entry_id
    WHERE b.payer_kind=NEW.payer_kind AND b.payer_id=NEW.payer_id
      AND (b.expires_at IS NULL OR julianday(b.expires_at)>julianday('now'))
  ) WHERE cumulative>NEW.credits-available AND NEW.credits-(cumulative-available)>0;
END;
