-- D16.M4.2: a long job sent to a connected computer, so a later turn (another helper) can find and read it.
CREATE TABLE IF NOT EXISTS environment_jobs (
  tenant_id      TEXT NOT NULL,
  space_id       TEXT NOT NULL,
  project_id     TEXT NOT NULL,
  actor_id       TEXT NOT NULL,
  session_id     TEXT NOT NULL,
  action_id      TEXT NOT NULL,
  command        TEXT NOT NULL,
  environment_id TEXT NOT NULL,
  request_id     TEXT NOT NULL,
  request_run_id TEXT NOT NULL,
  reservation_id TEXT NOT NULL,
  created_at     INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, space_id, project_id, actor_id, request_id)
) WITHOUT ROWID;
