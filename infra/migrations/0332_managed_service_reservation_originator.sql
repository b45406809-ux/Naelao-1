-- Preserve the user who initiated an organization-funded managed-service operation.
ALTER TABLE managed_service_credit_reservations ADD COLUMN originator_user_id TEXT;
