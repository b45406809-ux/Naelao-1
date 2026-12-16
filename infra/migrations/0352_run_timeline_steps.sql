-- D19.8.5: per-step run timeline (30-day retention cleanup job not yet specified).
CREATE TABLE IF NOT EXISTS run_timeline_steps (
  run_id TEXT NOT NULL,
  step_index INTEGER NOT NULL,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('model_call','tool_call','step')),
  name TEXT NOT NULL,
  started_at TEXT NOT NULL,
  duration_ms INTEGER NOT NULL CHECK (duration_ms >= 0),
  status TEXT NOT NULL CHECK (status IN ('ok','error')),
  error_code TEXT,
  model TEXT,
  provider TEXT,
  tokens_in INTEGER NOT NULL DEFAULT 0,
  tokens_out INTEGER NOT NULL DEFAULT 0,
  cost_usd_micro INTEGER NOT NULL DEFAULT 0,
  ttft_ms INTEGER,
  PRIMARY KEY (run_id, step_index)
);
CREATE INDEX IF NOT EXISTS idx_run_timeline_steps_tenant_started ON run_timeline_steps (tenant_id, started_at);
