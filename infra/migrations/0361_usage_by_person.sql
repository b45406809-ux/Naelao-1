-- Each product user's allowance is counted from their own events.
CREATE INDEX IF NOT EXISTS idx_usage_events_person_time ON usage_events(org_id, originator_user_id, recorded_at);
