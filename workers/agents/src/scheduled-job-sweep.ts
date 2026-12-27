import { computeNextRunInZone, cronDueAtInZone } from "@naelao/events";

/** D09.8.9: the per-minute due sweep. `next_run_at` narrows the query; `last_run_at` decides what is due. */
export interface DueSweepRow {
  id: string; space_id: string; tenant_id: string; project_id: string; cron_expression: string; tz: string | null;
  last_run_at: number | null; created_at: string; consecutive_failures: number;
  quiet_hours_start: string | null; quiet_hours_end: string | null; quiet_hours_timezone: string;
  /** 1 when this is a one-shot that already has a completed run. */
  spent?: number;
  params?: string | null;
}

/** D09.M2.4: a one-time schedule carries the instant it runs at. `once` without it is a row written
 * before run_at existed, whose pinned cron still names the minute. */
export function oneTimeSchedule(params: string | null | undefined): { once: boolean; runAt: number | null } {
  try {
    const value = JSON.parse(params || "{}") as { _one_shot?: unknown; _run_at?: unknown };
    return { once: value._one_shot === true, runAt: value._one_shot === true && typeof value._run_at === "number" && Number.isFinite(value._run_at) ? value._run_at : null };
  } catch { return { once: false, runAt: null }; }
}

export interface DueSweepMessage { kind: "scheduled_job"; spaceId: string; tenantId: string; jobId: string; sweepKey: number; request_id: string }

/** Minutes after the due time at which an unfinished fire is offered again (busy bot, quiet hours). */
export function isRetryMinute(minutesLate: number): boolean {
  return minutesLate === 0 || minutesLate === 1 || minutesLate === 5 || minutesLate % 15 === 0;
}

const DAY_MS = 86_400_000;

export async function sweepDueScheduledJobs(input: {
  db: D1Database; now: number; pageSize: number;
  quiet: (row: DueSweepRow, now: number) => boolean;
  send: (message: DueSweepMessage, delaySeconds: number) => void;
  broken: (row: DueSweepRow, error: string) => Promise<void>;
}): Promise<void> {
  const { db, now } = input;
  // Cron triggers run late in their minute (:53 on staging), so look one minute ahead and let the queue hold it.
  const horizon = now + 60_000;
  for (let cursor = "";;) {
    const { results } = await db.prepare(`SELECT sj.id, sj.space_id, sj.tenant_id, sj.project_id, sj.cron_expression, sj.tz,
          sj.last_run_at, sj.created_at, sj.quiet_hours_start, sj.quiet_hours_end, sj.quiet_hours_timezone, sj.consecutive_failures, sj.params,
          CASE WHEN json_valid(sj.params) AND json_extract(sj.params, '$._one_shot') = 1 THEN EXISTS (SELECT 1 FROM scheduled_job_dispatches d
            WHERE d.job_id = sj.id AND d.status = 'completed') ELSE 0 END AS spent
        FROM scheduled_jobs sj
        JOIN spaces s ON s.id = sj.space_id AND s.status = 'active'
       WHERE sj.enabled = 1 AND (sj.next_run_at IS NULL OR sj.next_run_at <= ?) AND sj.id > ?
       ORDER BY sj.id LIMIT ?`).bind(horizon, cursor, input.pageSize).all<DueSweepRow>();
    for (const row of results) {
      try {
        // T0-28: a one-shot that ran never runs again, even if switching it off failed at the time.
        if (row.spent) {
          await db.prepare("UPDATE scheduled_jobs SET enabled = 0, status = 'completed' WHERE id = ? AND tenant_id = ?")
            .bind(row.id, row.tenant_id).run();
          continue;
        }
        const tz = row.tz || "UTC";
        const created = Date.parse(row.created_at);
        const oneTime = oneTimeSchedule(row.params);
        let runAt = oneTime.runAt;
        if (oneTime.once && runAt === null && Number.isFinite(created)) {
          // Move an older one-time row to run_at: the first time its pinned cron named after it was made.
          runAt = computeNextRunInZone(row.cron_expression, created - 60_000, tz);
          if (runAt !== null) await db.prepare("UPDATE scheduled_jobs SET params = json_set(params, '$._run_at', ?) WHERE id = ? AND tenant_id = ?")
            .bind(runAt, row.id, row.tenant_id).run();
        }
        const due = runAt !== null ? (runAt <= horizon ? runAt : null)
          : cronDueAtInZone(row.cron_expression, row.last_run_at ?? (Number.isFinite(created) ? created : now), horizon, tz);
        if (due === null) {
          // Nothing owed: remember when to look again.
          await db.prepare("UPDATE scheduled_jobs SET next_run_at = ? WHERE id = ? AND tenant_id = ?")
            .bind(runAt ?? computeNextRunInZone(row.cron_expression, horizon, tz) ?? now + DAY_MS, row.id, row.tenant_id).run();
          continue;
        }
        const minutesLate = Math.max(0, Math.floor(now / 60_000) - Math.floor(due / 60_000));
        if (input.quiet(row, Math.max(now, due)) || !isRetryMinute(minutesLate)) continue;
        // One key per attempt: a redelivered message cannot run twice, a later retry can still run.
        input.send({ kind: "scheduled_job", spaceId: row.space_id, tenantId: row.tenant_id, jobId: row.id,
          sweepKey: Math.floor(due / 60_000) + minutesLate, request_id: crypto.randomUUID() },
          Math.max(0, Math.ceil((due - now) / 1000)));
      } catch (error) {
        await input.broken(row, error instanceof Error ? error.message : "schedule_unreadable");
      }
    }
    if (results.length < input.pageSize) return;
    cursor = results[results.length - 1]!.id;
  }
}
