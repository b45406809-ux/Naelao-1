/**
 * W0 staging smoke evidence. This module cannot provision, authorize, or
 * choose a tenant; the private staging entry point must do that first.
 */
type Requester = (path: string, body: Record<string, unknown>) => Promise<Response>;
export type QaSeedLeg = { name: "billing" | "artifact"; call: Requester; seed: string; unseed: string; rows: Record<string, unknown>[] };

export const QA_SEED_TICK_MS = 300_000;
export const QA_SEED_ADMISSION_MS = 120_000;

/**
 * Cron `scheduledTime` may arrive in epoch seconds or epoch milliseconds. Values below 1e11 are
 * seconds (1e11 ms is 1973; 1e11 s is far in the future), so they are scaled to milliseconds.
 */
export function normalizeCronScheduledTime(value: number): number {
  return Number.isSafeInteger(value) && value > 0 && value < 100_000_000_000 ? value * 1000 : value;
}

/**
 * Accepts a request only for its own armed tick. The cron may run a few seconds after the tick
 * (bounded drift, never before it), and the request is honoured only inside the admission window.
 * The tick in the request is the identity of the run; the cron clock only bounds when it can run.
 */
export function getQaSeedRunMode(environment: string, seedEnabled: string | undefined,
  request: string | undefined, scheduledTime: number, now: number): "prepare" | "smoke" | "cleanup" | "foreground" | "foreground-cleanup" | null {
  if (environment !== "staging" || seedEnabled !== "true" || !request ||
    !Number.isFinite(now) || !Number.isSafeInteger(scheduledTime)) return null;
  const [mode, tick, extra] = request.split(":");
  if (extra !== undefined || !/^\d+$/.test(tick ?? "")) return null;
  const tickMs = Number(tick);
  if (!Number.isSafeInteger(tickMs) || tickMs <= 0 || tickMs % QA_SEED_TICK_MS !== 0) return null;
  const drift = normalizeCronScheduledTime(scheduledTime) - tickMs;
  if (drift < 0 || drift >= QA_SEED_ADMISSION_MS || now < tickMs || now - tickMs >= QA_SEED_ADMISSION_MS) return null;
  return mode === "prepare" || mode === "smoke" || mode === "cleanup" || mode === "foreground" || mode === "foreground-cleanup" ? mode : null;
}

async function readCount(response: Response, batch: string, key: string, expected: number): Promise<boolean> {
  if (!response.ok) return false;
  const row = await response.json() as { seed_batch_id?: string; inserted?: number; deleted?: number };
  return row.seed_batch_id === batch && (key === "inserted" ? row.inserted : row.deleted) === expected;
}

export async function runQaSeedBatch(spaceId: string, batch: string, legs: readonly QaSeedLeg[], cleanupOnly = false) {
  const receipts: { name: QaSeedLeg["name"]; seeded: boolean; cleaned: boolean; empty: boolean }[] = [];
  for (const leg of legs) {
    let seeded = false;
    let cleaned = false;
    let empty = false;
    const target = { space_id: spaceId, seed_batch_id: batch };
    try {
      if (!cleanupOnly) seeded = await readCount(await leg.call(leg.seed, { ...target, rows: leg.rows }), batch, "inserted", 1);
    } catch {
      // The call may have written before its response was lost. Always clean the exact batch.
    } finally {
      try {
        const response = await leg.call(leg.unseed, target);
        if (response.ok) {
          const result = await response.json() as { seed_batch_id?: string; deleted?: number };
          cleaned = result.seed_batch_id === batch && (result.deleted === 1 || ((!seeded || cleanupOnly) && result.deleted === 0));
        }
        if (cleaned) empty = await readCount(await leg.call(leg.unseed, target), batch, "deleted", 0);
      } catch { /* No more writes when cleanup is unverified. */ }
    }
    receipts.push({ name: leg.name, seeded, cleaned, empty });
    if (!empty || (!cleanupOnly && !seeded)) break;
  }
  return { batch, cleanupOnly, receipts,
    success: receipts.length === legs.length && receipts.every(r => r.empty && (cleanupOnly || r.seeded)) };
}
