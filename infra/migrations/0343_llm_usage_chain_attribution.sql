-- Preserve verified group mention chain identity through the canonical reservation and usage row.
ALTER TABLE llm_token_reservations ADD COLUMN chain_id TEXT;
ALTER TABLE usage_events ADD COLUMN chain_id TEXT;
CREATE INDEX idx_usage_events_chain_id ON usage_events(chain_id,recorded_at) WHERE chain_id IS NOT NULL;
