-- D12.M5.4: numbers that texted STOP. Keyed by the two phone numbers, not the binding, so detaching
-- and re-adding a number does not forget who opted out.
CREATE TABLE IF NOT EXISTS assistant_sms_suppressions (
  sender_number TEXT NOT NULL,
  recipient_number TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (sender_number, recipient_number)
);
