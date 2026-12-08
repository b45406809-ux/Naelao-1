-- Refund entries must reverse a real debit for the same payer and cannot exceed it.
-- Existing idempotency replays bypass this check so DAO replay comparison can return the
-- original result (or report a payload conflict) without counting the refund twice.
CREATE TRIGGER IF NOT EXISTS credit_ledger_validate_refund
BEFORE INSERT ON credit_ledger
WHEN NEW.entry_type = 'refund'
  AND NOT EXISTS (
    SELECT 1 FROM credit_ledger prior
    WHERE prior.payer_kind = NEW.payer_kind
      AND prior.payer_id = NEW.payer_id
      AND prior.idempotency_key = NEW.idempotency_key
  )
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM credit_ledger source
    WHERE source.id = NEW.related_entry_id
      AND source.payer_kind = NEW.payer_kind
      AND source.payer_id = NEW.payer_id
      AND source.entry_type = 'grant'
      AND EXISTS (SELECT 1 FROM credit_ledger_buckets bucket WHERE bucket.source_entry_id = source.id)
      AND COALESCE((SELECT SUM(refund.delta_credits) FROM credit_ledger refund
        WHERE refund.related_entry_id = source.id AND refund.entry_type = 'refund'), 0) + NEW.delta_credits
        <= COALESCE((SELECT SUM(-debit.delta_credits) FROM credit_ledger debit
          WHERE debit.related_entry_id = source.id AND debit.entry_type = 'debit'), 0)
  ) THEN RAISE(ABORT, 'credit_refund_invalid') END;
END;
