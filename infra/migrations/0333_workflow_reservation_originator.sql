-- Retain the initiating user for user-started workflow budget reservations.
ALTER TABLE workflow_budget_reservations ADD COLUMN originator_user_id TEXT;
