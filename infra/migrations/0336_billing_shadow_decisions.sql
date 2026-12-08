CREATE TABLE IF NOT EXISTS billing_shadow_decisions (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  reservation_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  decision_set_json TEXT NOT NULL,
  would_refuse INTEGER NOT NULL CHECK (would_refuse IN (0,1)),
  evaluated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(org_id,space_id,reservation_id)
);
CREATE INDEX IF NOT EXISTS idx_billing_shadow_decisions_org_time
  ON billing_shadow_decisions(org_id,evaluated_at DESC);
CREATE TRIGGER IF NOT EXISTS billing_shadow_decisions_no_update
BEFORE UPDATE ON billing_shadow_decisions
BEGIN
  SELECT RAISE(ABORT,'billing_shadow_decision_immutable');
END;
CREATE TRIGGER IF NOT EXISTS billing_shadow_decisions_no_delete
BEFORE DELETE ON billing_shadow_decisions
BEGIN
  SELECT RAISE(ABORT,'billing_shadow_decision_immutable');
END;
