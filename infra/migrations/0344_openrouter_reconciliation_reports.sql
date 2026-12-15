-- Persist bounded, immutable daily reconciliation evidence for safe retries and later alert delivery.
CREATE TABLE openrouter_reconciliation_reports (
  id TEXT PRIMARY KEY CHECK(length(id) BETWEEN 1 AND 160),
  report_day TEXT NOT NULL CHECK(length(report_day)=10),
  usage_count INTEGER NOT NULL CHECK(usage_count>=0),
  provider_cost_micros INTEGER NOT NULL CHECK(provider_cost_micros>=0),
  activity_cost_micros INTEGER CHECK(activity_cost_micros IS NULL OR activity_cost_micros>=0),
  mismatch_micros INTEGER CHECK(mismatch_micros IS NULL OR mismatch_micros>=0),
  mismatch_rate REAL CHECK(mismatch_rate IS NULL OR mismatch_rate>=0),
  missing_generation_count INTEGER NOT NULL CHECK(missing_generation_count>=0),
  missing_generations_json TEXT NOT NULL CHECK(json_valid(missing_generations_json) AND length(missing_generations_json)<=32768),
  missing_generations_truncated INTEGER NOT NULL CHECK(missing_generations_truncated IN (0,1)),
  alert INTEGER NOT NULL CHECK(alert IN (0,1)),
  created_at TEXT NOT NULL
);
CREATE INDEX idx_openrouter_reconciliation_reports_day ON openrouter_reconciliation_reports(report_day,created_at);
CREATE TRIGGER openrouter_reconciliation_reports_no_update BEFORE UPDATE ON openrouter_reconciliation_reports
BEGIN SELECT RAISE(ABORT,'openrouter_reconciliation_reports_append_only'); END;
CREATE TRIGGER openrouter_reconciliation_reports_no_delete BEFORE DELETE ON openrouter_reconciliation_reports
BEGIN SELECT RAISE(ABORT,'openrouter_reconciliation_reports_append_only'); END;
