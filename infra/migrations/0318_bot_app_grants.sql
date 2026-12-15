-- Per-bot app permissions for Connected apps → "Who can touch what". Additive only.
-- One row narrows what one bot (project) may do through one connected app in a Space. app_key is
-- the registered connection name (mcp_servers.name). owner_user_id is '' for a business (shared)
-- connection and the member's own id for a personal connection, which only that member may set.
-- A missing row means today's behaviour exactly (read and write as before), so every stored level
-- is a restriction: no_access hides the app from the bot, asks_first routes each action through
-- the existing approval flow, read refuses write/side-effect actions, read_write is as before.
CREATE TABLE IF NOT EXISTS bot_app_grants (
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  app_key TEXT NOT NULL,
  owner_user_id TEXT NOT NULL DEFAULT '',
  project_id TEXT NOT NULL,
  level TEXT NOT NULL CHECK (level IN ('no_access', 'asks_first', 'read', 'read_write')),
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (tenant_id, space_id, app_key, owner_user_id, project_id)
);
CREATE INDEX IF NOT EXISTS idx_bot_app_grants_project
  ON bot_app_grants(tenant_id, space_id, project_id);

-- Every change to a grant, like connector_alias_audit for neighbouring connector actions.
CREATE TABLE IF NOT EXISTS bot_app_grant_audit (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  app_key TEXT NOT NULL,
  owner_user_id TEXT NOT NULL DEFAULT '',
  project_id TEXT NOT NULL,
  previous_level TEXT,
  level TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_bot_app_grant_audit_scope
  ON bot_app_grant_audit(tenant_id, space_id, created_at DESC);
