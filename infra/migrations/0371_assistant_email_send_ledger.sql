-- D12b.8.5: the host's send ledger for the assistant mailbox. A row is written before the transport is called, so a
-- send whose outcome is unknown stays visible and is never repeated blindly. One row per message and per
-- idempotency key; it is removed with its message or mailbox. Additive only.
CREATE TABLE IF NOT EXISTS assistant_email_send_ledger (
  identity_id TEXT NOT NULL REFERENCES assistant_communication_identities(id) ON DELETE CASCADE,
  message_id TEXT NOT NULL REFERENCES assistant_communication_messages(id) ON DELETE CASCADE,
  idempotency_key TEXT NOT NULL,
  backend TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('dispatching','sent','rejected','unknown')),
  provider_message_id TEXT,
  error_code TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (identity_id, message_id),
  UNIQUE (identity_id, idempotency_key)
);
