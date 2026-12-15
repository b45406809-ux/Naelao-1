-- A one-time invite token is retained only in an encrypted payload until delivery finishes.
-- The invitation ledger itself continues to store a one-way HMAC of the bearer token.
CREATE TABLE space_member_invitation_email_outbox (
  operation_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  invitation_id TEXT NOT NULL UNIQUE,
  recipient_hash TEXT NOT NULL,
  encrypted_payload TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sending', 'accepted', 'failed', 'cancelled')),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  next_attempt_at TEXT NOT NULL DEFAULT (datetime('now')),
  lease_token TEXT,
  lease_until TEXT,
  last_error_code TEXT,
  provider_receipt_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  accepted_at TEXT
);
CREATE INDEX idx_space_member_invitation_email_outbox_due
  ON space_member_invitation_email_outbox(status, next_attempt_at, lease_until);
