-- D09.8.5: scheduled job revisions (expand step; legacy rows get one initial revision).
ALTER TABLE scheduled_jobs ADD COLUMN owner_user_id TEXT;
ALTER TABLE scheduled_jobs ADD COLUMN status TEXT NOT NULL DEFAULT 'active';
ALTER TABLE scheduled_jobs ADD COLUMN active_revision_id TEXT;
ALTER TABLE scheduled_jobs ADD COLUMN pending_revision_id TEXT;
ALTER TABLE scheduled_jobs ADD COLUMN next_run_at INTEGER;
ALTER TABLE scheduled_jobs ADD COLUMN tz TEXT NOT NULL DEFAULT 'UTC';

CREATE TABLE IF NOT EXISTS scheduled_job_revisions (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  revision_no INTEGER NOT NULL,
  parent_revision_id TEXT,
  author_kind TEXT NOT NULL CHECK (author_kind IN ('owner','bot','space_admin','template','system')),
  author_user_id TEXT,
  source_message_id TEXT,
  source_chat_id TEXT,
  schedule_json TEXT NOT NULL DEFAULT '{}',
  rules_json TEXT NOT NULL DEFAULT '{}',
  instruction_text TEXT,
  direction TEXT NOT NULL CHECK (direction IN ('initial','tighten','loosen','mixed','neutral')),
  state TEXT NOT NULL CHECK (state IN ('active','pending_confirmation','superseded','rejected','expired')),
  created_at INTEGER NOT NULL,
  decided_at INTEGER,
  decided_by TEXT,
  UNIQUE (job_id, revision_no)
);
CREATE INDEX IF NOT EXISTS idx_scheduled_job_revisions_job_state ON scheduled_job_revisions(job_id, state);
CREATE UNIQUE INDEX IF NOT EXISTS idx_scheduled_job_revisions_one_active ON scheduled_job_revisions(job_id) WHERE state = 'active';
CREATE UNIQUE INDEX IF NOT EXISTS idx_scheduled_job_revisions_one_pending ON scheduled_job_revisions(job_id) WHERE state = 'pending_confirmation';
CREATE INDEX IF NOT EXISTS idx_scheduled_jobs_due ON scheduled_jobs(enabled, status, next_run_at);

INSERT INTO scheduled_job_revisions
  (id, job_id, revision_no, parent_revision_id, author_kind, author_user_id, source_message_id, source_chat_id,
   schedule_json, rules_json, instruction_text, direction, state, created_at, decided_at, decided_by)
SELECT lower(hex(randomblob(16))), sj.id, 1, NULL, 'system', sj.created_by_user_id, NULL, NULL,
  json_object('cron', sj.cron_expression, 'tz', sj.tz),
  json_object(
    'max_run_credits', CASE WHEN sj.max_run_credits > 0 THEN sj.max_run_credits ELSE 50 END,
    'max_runs_per_day', 24,
    'allowed_actions', json(sj.approved_actions_json),
    'quiet_hours', CASE WHEN sj.quiet_hours_start IS NULL THEN NULL
                        ELSE json_object('start', sj.quiet_hours_start, 'end', sj.quiet_hours_end, 'tz', sj.quiet_hours_timezone) END),
  sj.goal, 'initial', 'active',
  CAST(strftime('%s', 'now') AS INTEGER) * 1000, NULL, NULL
FROM scheduled_jobs sj
WHERE NOT EXISTS (SELECT 1 FROM scheduled_job_revisions r WHERE r.job_id = sj.id);

UPDATE scheduled_jobs SET active_revision_id = (
  SELECT r.id FROM scheduled_job_revisions r WHERE r.job_id = scheduled_jobs.id AND r.state = 'active')
WHERE active_revision_id IS NULL;

UPDATE scheduled_jobs SET owner_user_id = created_by_user_id WHERE owner_user_id IS NULL;
UPDATE scheduled_jobs SET status = 'paused' WHERE enabled = 0 AND status = 'active';
