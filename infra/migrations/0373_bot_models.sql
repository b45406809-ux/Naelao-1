-- 11.G9: the model each bot runs on, set by its owner or a Space admin. No row means the Space default.
CREATE TABLE IF NOT EXISTS bot_models (
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  model TEXT NOT NULL,
  set_by TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (tenant_id, space_id, project_id)
);
