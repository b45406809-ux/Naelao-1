import type { D1Database } from "@cloudflare/workers-types";
import { loadOpenRouterDayUsage, persistOpenRouterReconciliationReport, runOpenRouterReconciliationJob,
  type OpenRouterReconciliationReport } from "./openrouter-reconciliation.js";

/** The daily cron in wrangler.toml; the other crons (every 5 minutes, hourly) never reconcile. */
export const OPENROUTER_RECONCILIATION_CRON = "0 0 * * *";
const DAY_MS = 86_400_000;
const VERIFY_CHUNK = 50;

/** A firing at 00:00 UTC reconciles the UTC day that has just ended. */
export function reconciliationDayForFiring(scheduledTime: number): string {
  if (!Number.isFinite(scheduledTime)) throw new RangeError("openrouter_reconciliation_schedule_time_invalid");
  return new Date(Math.floor(scheduledTime / DAY_MS) * DAY_MS - DAY_MS).toISOString().slice(0, 10);
}

/** Generation ids are verified against the receipts persisted when each provider response was settled.
 *  Account-level totals need OpenRouter's activity endpoint, which is not configured, so the mismatch
 *  check stays off (activityCostMicros = null) until an approved read path is wired. */
async function verifyPersistedReceipts(db: D1Database, ids: string[]): Promise<ReadonlySet<string>> {
  const verified = new Set<string>();
  for (let offset = 0; offset < ids.length; offset += VERIFY_CHUNK) {
    const chunk = ids.slice(offset, offset + VERIFY_CHUNK);
    const result = await db.prepare(`SELECT DISTINCT generation_id FROM openrouter_generation_receipts WHERE generation_id IN (${chunk.map(() => "?").join(",")})`)
      .bind(...chunk).all<{ generation_id: string }>();
    for (const row of result.results ?? []) verified.add(row.generation_id);
  }
  return verified;
}

export interface OpenRouterReconciliationScheduleResult {
  day: string;
  reportId: string;
  inserted: boolean;
  replayed: boolean;
  report: OpenRouterReconciliationReport;
}

/** Cron entry point. Persists the day's report (append-only, replay-safe) and raises a structured
 *  alert when the report flags drift. Returns null for any cron other than the daily one. */
export async function runOpenRouterReconciliationSchedule(input: {
  db: D1Database;
  cron: string;
  scheduledTime: number;
  log?: (event: string, payload: Record<string, unknown>) => void;
}): Promise<OpenRouterReconciliationScheduleResult | null> {
  if (input.cron !== OPENROUTER_RECONCILIATION_CRON) return null;
  const day = reconciliationDayForFiring(input.scheduledTime);
  const report = await runOpenRouterReconciliationJob({ day, dependencies: {
    loadUsage: (start, end) => loadOpenRouterDayUsage(input.db, start, end),
    loadActivityCostMicros: async () => null,
    verifyGenerationIds: (ids) => verifyPersistedReceipts(input.db, ids),
  } });
  const reportId = `openrouter-reconciliation:${day}`;
  const receipt = await persistOpenRouterReconciliationReport({ db: input.db, reportId, reportDay: day, report,
    createdAt: new Date(input.scheduledTime).toISOString() });
  const log = input.log ?? ((event, payload) => console.info(event, payload));
  if (report.alert) {
    log("billing_openrouter_reconciliation_alert", { reportId, reportDay: day, usageCount: report.usageCount,
      missingGenerationCount: report.missingGenerations.length, mismatchRate: report.mismatchRate });
  }
  return { day, reportId, inserted: receipt.inserted, replayed: receipt.replayed, report };
}
