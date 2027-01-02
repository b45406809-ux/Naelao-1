-- Part 36 B: what an installed extension asked to send or change. Each waits in Approvals (or runs under a daily
-- allowance an owner set), and is handed to the app at most once: it is marked 'unknown' before the call.
CREATE TABLE IF NOT EXISTS extension_app_changes (
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  installation_id TEXT NOT NULL,
  request_key TEXT NOT NULL,
  request_id TEXT NOT NULL UNIQUE,
  project_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  agent_do_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  entry_id TEXT NOT NULL,
  app TEXT NOT NULL,
  action TEXT NOT NULL,
  params_json TEXT NOT NULL,
  summary TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'waiting' CHECK(status IN ('waiting','done','failed','declined','expired','unknown')),
  approval_id TEXT,
  -- Set when it ran under the daily allowance instead of a yes.
  allowed_day TEXT,
  created_at TEXT NOT NULL,
  decided_at TEXT,
  PRIMARY KEY (tenant_id, space_id, installation_id, request_key)
);
CREATE INDEX IF NOT EXISTS idx_extension_app_changes_allowed
  ON extension_app_changes(tenant_id, space_id, installation_id, entry_id, action, allowed_day);

-- "Don't ask, up to N a day", set by an owner or admin for one action of one installation.
CREATE TABLE IF NOT EXISTS extension_app_allowances (
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  installation_id TEXT NOT NULL,
  entry_id TEXT NOT NULL,
  action TEXT NOT NULL,
  per_day INTEGER NOT NULL CHECK(per_day BETWEEN 1 AND 100),
  set_by TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, space_id, installation_id, entry_id, action)
);
