-- D02.W8 Space ownership transfer: one pending offer per Space; the offeree accepts or the offerer cancels.
CREATE TABLE IF NOT EXISTS space_ownership_transfers (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  from_end_user_id TEXT NOT NULL,
  to_end_user_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','cancelled')),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  resolved_at TEXT,
  resolved_by TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_space_ownership_one_pending
  ON space_ownership_transfers(tenant_id, space_id) WHERE status='pending';
