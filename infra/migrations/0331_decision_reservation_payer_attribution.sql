-- Decisions API plan-quota holds retain the tenant payer and initiating user through settlement.
ALTER TABLE decision_call_reservations ADD COLUMN payer_id TEXT;
ALTER TABLE decision_call_reservations ADD COLUMN originator_user_id TEXT;
UPDATE decision_call_reservations SET payer_id=org_id WHERE payer_id IS NULL;
UPDATE usage_events SET payer_id=org_id WHERE event_type='decision_tokens' AND payer_kind='plan_quota' AND payer_id IS NULL;
