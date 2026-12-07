-- Preserve the pre-dispatch money ceiling so late provider receipts cannot exceed admission.
ALTER TABLE llm_token_reservations ADD COLUMN max_charge_micros INTEGER
  CHECK (max_charge_micros IS NULL OR max_charge_micros >= 0);
