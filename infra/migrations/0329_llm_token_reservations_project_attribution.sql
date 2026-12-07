-- Preserve the project scope of a plan-metered LLM hold through its usage settlement.
ALTER TABLE llm_token_reservations ADD COLUMN project_id TEXT;
ALTER TABLE llm_token_reservations ADD COLUMN chat_id TEXT;
ALTER TABLE usage_events ADD COLUMN chat_id TEXT;
