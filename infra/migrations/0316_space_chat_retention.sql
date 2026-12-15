-- Per-Space chat-history retention and subspace (department) leads. Additive only.
--
-- space_chat_retention: owner/admin choose how long chat messages are kept. A missing row or a
-- NULL retention_days means "keep forever", which is the behaviour every existing Space keeps.
-- The Spaces Worker's scheduled sweep reads this table and asks each Space's SpaceDO to delete
-- messages older than the window in bounded batches (sessions with a retention hold are kept).
CREATE TABLE IF NOT EXISTS space_chat_retention (
  space_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  retention_days INTEGER CHECK (retention_days IS NULL OR retention_days IN (30, 90, 365)),
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  sweep_attempted_at TEXT,
  last_swept_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_space_chat_retention_due
  ON space_chat_retention (retention_days, last_swept_at);

-- space_department_leads: optional lead for a department (in-SpaceDO subspace). The lead must be a
-- current member of the parent Space; reads drop a lead who is no longer an active member.
CREATE TABLE IF NOT EXISTS space_department_leads (
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  department_id TEXT NOT NULL,
  lead_end_user_id TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (space_id, department_id)
);

CREATE INDEX IF NOT EXISTS idx_space_department_leads_tenant
  ON space_department_leads (tenant_id, space_id);
