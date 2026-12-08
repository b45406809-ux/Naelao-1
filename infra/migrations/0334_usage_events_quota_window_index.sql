-- Keep LLM/decision token window SUMs selective in tenants with large mixed usage ledgers.
CREATE INDEX IF NOT EXISTS idx_usage_org_event_window
  ON usage_events(org_id, event_type, recorded_at);
