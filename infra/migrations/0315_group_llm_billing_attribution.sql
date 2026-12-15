-- Caller, bot-owner and group attribution for plan-metered group chats.
-- Attribution is persisted beside the existing reservation/usage meter; this adds no wallet.
ALTER TABLE llm_token_reservations ADD COLUMN payer_user_id TEXT;
ALTER TABLE llm_token_reservations ADD COLUMN bot_owner_id TEXT;
ALTER TABLE llm_token_reservations ADD COLUMN group_id TEXT;

ALTER TABLE usage_events ADD COLUMN payer_user_id TEXT;
ALTER TABLE usage_events ADD COLUMN bot_owner_id TEXT;
ALTER TABLE usage_events ADD COLUMN group_id TEXT;
