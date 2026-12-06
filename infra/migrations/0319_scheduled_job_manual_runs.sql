-- Run from here: an owner/admin (or the job's creator) can start a scheduled workflow job by hand.
-- Additive only.
--   scheduled_jobs.created_by_user_id   who created the job; NULL for jobs created before this
--                                        migration (those can be started by Space owners/admins only).
--   scheduled_job_runs.requested_by_user_id  who started a run by hand; NULL for a scheduled tick.
-- A manual run reuses scheduled_job_dispatches with a negative sweep_key derived from the
-- caller's client request id, so the existing (job_id, sweep_key) primary key makes the request
-- idempotent and the existing running/outcome_unknown lease refuses an overlapping run.
ALTER TABLE scheduled_jobs ADD COLUMN created_by_user_id TEXT;
ALTER TABLE scheduled_job_runs ADD COLUMN requested_by_user_id TEXT;
