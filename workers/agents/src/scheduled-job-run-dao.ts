export interface ScheduledJobRunRecord {
  id: string;
  jobId: string;
  spaceId: string;
  tenantId: string;
  projectId: string;
  firedAt: number;
  ok: boolean;
  error?: string | null | undefined;
  durationMs?: number | null | undefined;
  skippedBusy?: boolean | undefined;
  runId?: string | null | undefined;
  outcomeStatus: string;
  attemptReceipt?: string | null | undefined;
  requestedByUserId?: string | null | undefined;
  seedBatchId?: string | null | undefined;
}

/** Shared Product/QA insert for scheduled-job history. Ordinary product rows use a NULL batch. */
export async function insertScheduledJobRunRow(db: D1Database, row: ScheduledJobRunRecord): Promise<void> {
  await db.prepare(`INSERT INTO scheduled_job_runs
    (id,job_id,space_id,tenant_id,project_id,fired_at,ok,error,duration_ms,skipped_busy,run_id,outcome_status,
     attempt_receipt,requested_by_user_id,seed_batch_id)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .bind(row.id, row.jobId, row.spaceId, row.tenantId, row.projectId, row.firedAt, row.ok ? 1 : 0,
      row.error ? row.error.slice(0, 2000) : null, row.durationMs ?? null, row.skippedBusy ? 1 : 0,
      row.runId ?? null, row.outcomeStatus, row.attemptReceipt ?? null, row.requestedByUserId ?? null,
      row.seedBatchId ?? null).run();
}

/** Insert-only idempotent fixture path; the caller validates the existing row on a conflict. */
export async function insertSeededScheduledJobRunRow(db: D1Database, row: ScheduledJobRunRecord): Promise<void> {
  if (!row.seedBatchId) throw new Error("qa_seed_batch_required");
  await db.prepare(`INSERT OR IGNORE INTO scheduled_job_runs
    (id,job_id,space_id,tenant_id,project_id,fired_at,ok,error,duration_ms,skipped_busy,run_id,outcome_status,
     attempt_receipt,requested_by_user_id,seed_batch_id)
    SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,NULL,?
      WHERE EXISTS (SELECT 1 FROM scheduled_jobs WHERE id=? AND space_id=? AND tenant_id=? AND project_id=? AND enabled=0)`)
    .bind(row.id, row.jobId, row.spaceId, row.tenantId, row.projectId, row.firedAt, row.ok ? 1 : 0,
      row.error ? row.error.slice(0, 2000) : null, row.durationMs ?? null, row.skippedBusy ? 1 : 0,
      row.runId ?? null, row.outcomeStatus, row.attemptReceipt ?? null, row.seedBatchId,
      row.jobId, row.spaceId, row.tenantId, row.projectId).run();
}
