-- D12.M5.3: when each person last wrote on WhatsApp. A free-form message is only allowed within 24 hours.
CREATE TABLE IF NOT EXISTS whatsapp_last_inbound (
  space_id TEXT NOT NULL,
  phone TEXT NOT NULL,
  received_at INTEGER NOT NULL,
  PRIMARY KEY (space_id, phone)
);
