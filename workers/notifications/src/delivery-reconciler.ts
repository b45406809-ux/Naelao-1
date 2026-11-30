type Db = Pick<D1Database, "prepare">;

export interface DeliveryReconcileOptions {
  /** Default true. Apply requires an explicit false. */
  dryRun?: boolean | undefined;
  /** A `dispatch_in_progress` claim older than this cannot still be mid-provider-call. Default 15. */
  olderThanMinutes?: number | undefined;
  limit?: number | undefined;
  tenantId?: string | null | undefined;
}

export interface DeliveryReconcileReport {
  dry_run: boolean;
  older_than_minutes: number;
  scanned: number;
  /** Claims abandoned by a crashed worker, marked (apply) or that would be (dry run) `dispatch_abandoned`. */
  abandoned: Array<{ tenant_id: string; notification_id: string; channel: string; provider: string }>;
  /** Replay-only rows: any retry of the same id answers 409 forever (needs a new notification_id). */
  ambiguous_total: number;
}

/**
 * Surface (and relabel) synchronous notification claims that never finished. The outcome stays
 * `attempt_ambiguous` on purpose: the provider may have accepted the message, so the platform must
 * not claim `not_sent`. The relabel makes the row distinguishable from a live in-flight claim and
 * is logged once as an operator signal. Dry-run reads only.
 */
export async function reconcileDeliveryAttempts(db: Db, options: DeliveryReconcileOptions = {}): Promise<DeliveryReconcileReport> {
  const dryRun = options.dryRun !== false;
  const olderThan = Math.max(1, Math.min(10_080, Math.trunc(options.olderThanMinutes ?? 15)));
  const limit = Math.max(1, Math.min(500, Math.trunc(options.limit ?? 200)));
  const tenantFilter = options.tenantId ? "AND tenant_id = ?" : "";
  const binds: unknown[] = options.tenantId ? [`-${olderThan} minutes`, options.tenantId, limit] : [`-${olderThan} minutes`, limit];
  const rows = await db.prepare(
    `SELECT tenant_id, notification_id, channel, provider FROM notification_delivery_attempts
      WHERE outcome = 'attempt_ambiguous' AND failure_code = 'dispatch_in_progress'
        AND julianday(updated_at) < julianday('now', ?) ${tenantFilter}
      ORDER BY updated_at LIMIT ?`,
  ).bind(...binds).all<{ tenant_id: string; notification_id: string; channel: string; provider: string }>();
  const total = await db.prepare(
    `SELECT COUNT(*) AS n FROM notification_delivery_attempts WHERE outcome = 'attempt_ambiguous' ${options.tenantId ? "AND tenant_id = ?" : ""}`,
  ).bind(...(options.tenantId ? [options.tenantId] : [])).first<{ n: number }>();

  const report: DeliveryReconcileReport = {
    dry_run: dryRun, older_than_minutes: olderThan, scanned: 0, abandoned: [], ambiguous_total: total?.n ?? 0,
  };
  for (const row of rows.results ?? []) {
    report.scanned++;
    if (!dryRun) {
      const result = await db.prepare(
        `UPDATE notification_delivery_attempts SET failure_code = 'dispatch_abandoned', updated_at = ?
          WHERE tenant_id = ? AND notification_id = ? AND channel = ? AND provider = ?
            AND outcome = 'attempt_ambiguous' AND failure_code = 'dispatch_in_progress'`,
      ).bind(new Date().toISOString(), row.tenant_id, row.notification_id, row.channel, row.provider).run();
      if (result.meta.changes !== 1) continue;
      console.warn(JSON.stringify({
        event: "notification_dispatch_abandoned", tenant_id: row.tenant_id, notification_id: row.notification_id,
        channel: row.channel, provider: row.provider,
      }));
    }
    report.abandoned.push(row);
  }
  return report;
}
