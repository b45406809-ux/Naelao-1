/** D10.M11.3: credits pay for use past a full window, only for the account that bought them and only once
 *  it has turned them on with a monthly spending limit. Included usage is always spent first. */

import { PRODUCT_PEOPLE_SQL } from "./quota.js";

export interface ExtraUsage { enabled: boolean; monthlyLimitMicros: number | null; spentThisMonthMicros: number; balanceMicros: number }

const LEFT_SQL = "COALESCE(remaining_micros,micros)";

/** `account` is a signed-up person's id, or "" for the organisation itself. */
export async function extraUsage(db: D1Database, orgId: string, account = "", now = new Date()): Promise<ExtraUsage> {
  const theirs = account ? { sql: "originator_user_id=?", bindings: [account] }
    : { sql: `(originator_user_id IS NULL OR originator_user_id NOT IN (${PRODUCT_PEOPLE_SQL}))`, bindings: [orgId] };
  const row = await db.prepare(`SELECT
      (SELECT enabled FROM credit_account_settings WHERE org_id=? AND account=?) AS enabled,
      (SELECT monthly_limit_micros FROM credit_account_settings WHERE org_id=? AND account=?) AS monthly_limit,
      COALESCE((SELECT SUM(credit_micros) FROM usage_events WHERE org_id=? AND ${theirs.sql} AND recorded_at>=? AND credit_micros>0),0) AS spent,
      COALESCE((SELECT SUM(${LEFT_SQL}) FROM credit_topups WHERE org_id=? AND account=? AND expires_at>?),0) AS balance`)
    .bind(orgId, account, orgId, account, orgId, ...theirs.bindings, now.toISOString().slice(0, 7), orgId, account, now.toISOString())
    .first<{ enabled: number | null; monthly_limit: number | null; spent: number; balance: number }>();
  return { enabled: row?.enabled === 1, monthlyLimitMicros: row?.monthly_limit ?? null,
    spentThisMonthMicros: row?.spent ?? 0, balanceMicros: row?.balance ?? 0 };
}

/** How far past a full window the organisation may go right now. */
export function creditRoomMicros(extra: ExtraUsage): number {
  if (!extra.enabled || extra.monthlyLimitMicros === null) return 0;
  return Math.max(0, Math.min(extra.balanceMicros, extra.monthlyLimitMicros - extra.spentThisMonthMicros));
}

export async function setExtraUsage(db: D1Database, orgId: string, enabled: boolean, monthlyLimitMicros: number, account = ""): Promise<void> {
  await db.prepare(`INSERT INTO credit_account_settings(org_id,account,enabled,monthly_limit_micros,updated_at) VALUES(?,?,?,?,?)
    ON CONFLICT(org_id,account) DO UPDATE SET enabled=excluded.enabled,monthly_limit_micros=excluded.monthly_limit_micros,updated_at=excluded.updated_at`)
    .bind(orgId, account, enabled ? 1 : 0, monthlyLimitMicros, new Date().toISOString()).run();
}

/** Takes `micros` from the purchases, the one that expires soonest first. Returns what could be taken. */
export async function takeFromTopups(db: D1Database, orgId: string, micros: number, account = "", now = new Date()): Promise<number> {
  let owed = micros;
  const packs = (await db.prepare(`SELECT payment_id,${LEFT_SQL} AS left_micros FROM credit_topups WHERE org_id=? AND account=? AND expires_at>? AND ${LEFT_SQL}>0 ORDER BY expires_at`)
    .bind(orgId, account, now.toISOString()).all<{ payment_id: string; left_micros: number }>()).results ?? [];
  for (const pack of packs) {
    if (owed <= 0) break;
    const take = Math.min(pack.left_micros, owed);
    const updated = await db.prepare(`UPDATE credit_topups SET remaining_micros=${LEFT_SQL}-? WHERE payment_id=? AND org_id=? AND ${LEFT_SQL}>=?`)
      .bind(take, pack.payment_id, orgId, take).run();
    if (updated.meta.changes) owed -= take;
  }
  return micros - owed;
}
