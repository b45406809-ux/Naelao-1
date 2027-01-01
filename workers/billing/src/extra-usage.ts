/** D10.M11.3: credits pay for use past a full window, only for the organisation that bought them and only once
 *  its owner has turned them on with a monthly spending limit. Included usage is always spent first. */

export interface ExtraUsage { enabled: boolean; monthlyLimitMicros: number | null; spentThisMonthMicros: number; balanceMicros: number }

const LEFT_SQL = "COALESCE(remaining_micros,micros)";

export async function extraUsage(db: D1Database, orgId: string, now = new Date()): Promise<ExtraUsage> {
  const row = await db.prepare(`SELECT
      (SELECT enabled FROM credit_settings WHERE org_id=?) AS enabled,
      (SELECT monthly_limit_micros FROM credit_settings WHERE org_id=?) AS monthly_limit,
      COALESCE((SELECT SUM(credit_micros) FROM usage_events WHERE org_id=? AND recorded_at>=? AND credit_micros>0),0) AS spent,
      COALESCE((SELECT SUM(${LEFT_SQL}) FROM credit_topups WHERE org_id=? AND expires_at>?),0) AS balance`)
    .bind(orgId, orgId, orgId, now.toISOString().slice(0, 7), orgId, now.toISOString())
    .first<{ enabled: number | null; monthly_limit: number | null; spent: number; balance: number }>();
  return { enabled: row?.enabled === 1, monthlyLimitMicros: row?.monthly_limit ?? null,
    spentThisMonthMicros: row?.spent ?? 0, balanceMicros: row?.balance ?? 0 };
}

/** How far past a full window the organisation may go right now. */
export function creditRoomMicros(extra: ExtraUsage): number {
  if (!extra.enabled || extra.monthlyLimitMicros === null) return 0;
  return Math.max(0, Math.min(extra.balanceMicros, extra.monthlyLimitMicros - extra.spentThisMonthMicros));
}

export async function setExtraUsage(db: D1Database, orgId: string, enabled: boolean, monthlyLimitMicros: number): Promise<void> {
  await db.prepare(`INSERT INTO credit_settings(org_id,enabled,monthly_limit_micros,updated_at) VALUES(?,?,?,?)
    ON CONFLICT(org_id) DO UPDATE SET enabled=excluded.enabled,monthly_limit_micros=excluded.monthly_limit_micros,updated_at=excluded.updated_at`)
    .bind(orgId, enabled ? 1 : 0, monthlyLimitMicros, new Date().toISOString()).run();
}

/** Takes `micros` from the purchases, the one that expires soonest first. Returns what could be taken. */
export async function takeFromTopups(db: D1Database, orgId: string, micros: number, now = new Date()): Promise<number> {
  let owed = micros;
  const packs = (await db.prepare(`SELECT payment_id,${LEFT_SQL} AS left_micros FROM credit_topups WHERE org_id=? AND expires_at>? AND ${LEFT_SQL}>0 ORDER BY expires_at`)
    .bind(orgId, now.toISOString()).all<{ payment_id: string; left_micros: number }>()).results ?? [];
  for (const pack of packs) {
    if (owed <= 0) break;
    const take = Math.min(pack.left_micros, owed);
    const updated = await db.prepare(`UPDATE credit_topups SET remaining_micros=${LEFT_SQL}-? WHERE payment_id=? AND org_id=? AND ${LEFT_SQL}>=?`)
      .bind(take, pack.payment_id, orgId, take).run();
    if (updated.meta.changes) owed -= take;
  }
  return micros - owed;
}
