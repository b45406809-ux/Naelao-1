-- D20.8.6: outbound event subscriptions — optional Project scope, secret rotation with an overlap, and auto-disable.
ALTER TABLE webhook_subscriptions ADD COLUMN project_id TEXT;
ALTER TABLE webhook_subscriptions ADD COLUMN previous_secret TEXT;
ALTER TABLE webhook_subscriptions ADD COLUMN previous_secret_expires_at TEXT;
ALTER TABLE webhook_subscriptions ADD COLUMN failing_since TEXT;
ALTER TABLE webhook_subscriptions ADD COLUMN disabled_reason TEXT;
ALTER TABLE webhook_subscriptions ADD COLUMN created_by_user_id TEXT;
