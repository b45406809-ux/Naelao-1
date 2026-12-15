-- Operator-editable plan classes (usage billing model v3). The platform operator edits classes and their plans in
-- the dashboard; DEFAULT_PLAN_CATALOG in @naelao/billing-core is the seed and stays the fallback when no row exists.
-- Additive tables only. Not applied remotely by the task that added it.
CREATE TABLE IF NOT EXISTS plan_classes (
  id TEXT PRIMARY KEY,
  revision INTEGER NOT NULL,
  body_json TEXT NOT NULL,
  archived INTEGER NOT NULL DEFAULT 0,
  updated_by TEXT,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS plan_class_revisions (
  id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  body_json TEXT NOT NULL,
  updated_by TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (id, revision)
);
