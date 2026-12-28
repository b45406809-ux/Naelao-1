-- D12.M5.2: what the provider later says happened to a sent message (delivered, read or failed).
ALTER TABLE notification_delivery_attempts ADD COLUMN delivery_status TEXT CHECK(delivery_status IS NULL OR delivery_status IN ('sent','delivered','read','failed'));
ALTER TABLE notification_delivery_attempts ADD COLUMN delivery_status_at TEXT;
CREATE INDEX IF NOT EXISTS idx_notification_delivery_receipt ON notification_delivery_attempts (tenant_id, provider_receipt_id);
