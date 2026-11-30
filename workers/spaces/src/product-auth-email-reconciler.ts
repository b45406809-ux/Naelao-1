import { HIGH_ATTEMPT_ALERT_THRESHOLD, MAX_ATTEMPTS, NON_RETRYABLE_ERROR_CODES } from "./product-auth-email-outbox.js";

type Db = Pick<D1Database, "prepare">;

export type OutboxReconcileReason = "non_retryable_error" | "attempts_exhausted" | "stale";

export interface OutboxReconcileOptions {
  /** Default true. Apply requires an explicit false. */
  dryRun?: boolean | undefined;
  /** Rows older than this can no longer produce a useful email (reset token 1h, verify 24h). Default 48. */
  staleHours?: number | undefined;
  /** Unfinished rows at/over this many attempts are reported as `high_attempts`. */
  alertAttempts?: number | undefined;
  limit?: number | undefined;
  tenantId?: string | null | undefined;
}

export interface OutboxReconcileReport {
  dry_run: boolean;
  stale_hours: number;
  scanned: number;
  /** Rows marked (apply) or that would be marked (dry run) `failed`. */
  terminalize: Array<{ operation_id: string; reason: OutboxReconcileReason; attempt_count: number; last_error_code: string | null }>;
  /** Unfinished rows at or over the alert threshold (operator signal, also logged). */
  high_attempts: Array<{ operation_id: string; attempt_count: number; last_error_code: string | null }>;
  counts: Record<OutboxReconcileReason, number>;
}

interface Row {
  operation_id: string; tenant_id: string; status: string; attempt_count: number;
  last_error_code: string | null; age_hours: number; lease_expired: number;
}

/** Pure classification so the rule is testable without a database. */
export function classifyAuthEmailOutboxRow(
  row: Pick<Row, "status" | "attempt_count" | "last_error_code" | "age_hours" | "lease_expired">,
  staleHours: number,
): OutboxReconcileReason | null {
  if (row.status !== "pending" && row.status !== "sending") return null;
  // An unexpired lease means a dispatcher is mid-send; never touch it.
  if (row.status === "sending" && !row.lease_expired) return null;
  if (row.last_error_code && NON_RETRYABLE_ERROR_CODES.has(row.last_error_code)) return "non_retryable_error";
  if (row.attempt_count >= MAX_ATTEMPTS) return "attempts_exhausted";
  if (row.age_hours >= staleHours) return "stale";
  return null;
}

/**
 * Move rows the dispatcher can never finish (D-021: stale rows stuck after a 409 replay) to the
 * terminal `failed` state. Dry-run reads only. Never touches a row with a live lease.
 */
export async function reconcileProductAuthEmailOutbox(db: Db, options: OutboxReconcileOptions = {}): Promise<OutboxReconcileReport> {
  const dryRun = options.dryRun !== false;
  const staleHours = Math.max(1, Math.min(24 * 365, Math.trunc(options.staleHours ?? 48)));
  const alertAttempts = Math.max(1, Math.trunc(options.alertAttempts ?? HIGH_ATTEMPT_ALERT_THRESHOLD));
  const limit = Math.max(1, Math.min(500, Math.trunc(options.limit ?? 200)));
  const tenantFilter = options.tenantId ? "AND tenant_id = ?" : "";
  const binds: unknown[] = options.tenantId ? [options.tenantId, limit] : [limit];
  const rows = await db.prepare(
    `SELECT operation_id, tenant_id, status, attempt_count, last_error_code,
            (julianday('now') - julianday(created_at)) * 24 AS age_hours,
            CASE WHEN status = 'sending' AND (lease_until IS NULL OR lease_until <= datetime('now')) THEN 1 ELSE 0 END AS lease_expired
       FROM product_auth_email_outbox
      WHERE status IN ('pending', 'sending') ${tenantFilter}
      ORDER BY created_at, operation_id LIMIT ?`,
  ).bind(...binds).all<Row>();

  const report: OutboxReconcileReport = {
    dry_run: dryRun, stale_hours: staleHours, scanned: 0, terminalize: [], high_attempts: [],
    counts: { non_retryable_error: 0, attempts_exhausted: 0, stale: 0 },
  };
  for (const row of rows.results ?? []) {
    report.scanned++;
    const reason = classifyAuthEmailOutboxRow(row, staleHours);
    if (!reason) {
      if (row.attempt_count >= alertAttempts) {
        report.high_attempts.push({ operation_id: row.operation_id, attempt_count: row.attempt_count, last_error_code: row.last_error_code });
        console.warn(JSON.stringify({
          event: "product_auth_email_outbox_high_attempts", operation_id: row.operation_id, tenant_id: row.tenant_id,
          attempt_count: row.attempt_count, error_code: row.last_error_code,
        }));
      }
      continue;
    }
    if (!dryRun) {
      const result = await db.prepare(
        `UPDATE product_auth_email_outbox
            SET status = 'failed', lease_token = NULL, lease_until = NULL,
                last_error_code = COALESCE(last_error_code, ?), updated_at = datetime('now')
          WHERE operation_id = ? AND status = ? AND (status = 'pending' OR lease_until IS NULL OR lease_until <= datetime('now'))`,
      ).bind(`reconciled_${reason}`, row.operation_id, row.status).run();
      if (result.meta.changes !== 1) continue; // lost a race with the dispatcher; leave it
      console.warn(JSON.stringify({
        event: "product_auth_email_outbox_reconciled", operation_id: row.operation_id, tenant_id: row.tenant_id,
        reason, attempt_count: row.attempt_count,
      }));
    }
    report.counts[reason]++;
    report.terminalize.push({ operation_id: row.operation_id, reason, attempt_count: row.attempt_count, last_error_code: row.last_error_code });
  }
  return report;
}
