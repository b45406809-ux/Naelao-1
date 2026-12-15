-- Separate the account paying for platform usage from the user who initiated the run.
ALTER TABLE llm_token_reservations ADD COLUMN payer_id TEXT;
ALTER TABLE llm_token_reservations ADD COLUMN originator_user_id TEXT;
ALTER TABLE usage_events ADD COLUMN payer_id TEXT;
ALTER TABLE usage_events ADD COLUMN originator_user_id TEXT;

-- Tenant identity is authoritative for plan and platform charges. Existing payer_user_id
-- was the caller field at reservation time, so it is the safest available originator backfill.
UPDATE llm_token_reservations SET payer_id=org_id, originator_user_id=payer_user_id
  WHERE payer_id IS NULL;
UPDATE usage_events SET payer_id=org_id, originator_user_id=payer_user_id
  WHERE payer_id IS NULL AND payer_kind IN ('platform','plan_quota');
