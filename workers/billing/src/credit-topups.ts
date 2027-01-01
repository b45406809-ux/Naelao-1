// D10.M11.3: bought credits. Spent after the plan's monthly credits, oldest expiry first, valid 12 months.
// Nothing is debited: what is left is worked out from the purchases and each past month's use above its plan.
import type { D1Database } from "@cloudflare/workers-types";
import { CREDIT_TOPUP_PACKS, TOPUP_CREDIT_VALIDITY_DAYS } from "@naelao/billing-core";
import type { NormalizedBillingEvent } from "@naelao/billing-core";

export type TopupPack = (typeof CREDIT_TOPUP_PACKS)[number];
export const TOPUP_PLAN_ENV: Readonly<Record<number, "WHOP_TOPUP_1000_PLAN_ID" | "WHOP_TOPUP_5000_PLAN_ID" | "WHOP_TOPUP_20000_PLAN_ID">> = {
  1000: "WHOP_TOPUP_1000_PLAN_ID", 5000: "WHOP_TOPUP_5000_PLAN_ID", 20000: "WHOP_TOPUP_20000_PLAN_ID",
};
export type TopupPlanIds = Partial<Record<(typeof TOPUP_PLAN_ENV)[number], string>>;

export interface TopupRow { micros: number; created_at: string; expires_at: string }

/** What is left of the purchases at `now`, after each earlier month's use above its plan was taken from them. */
export function remainingTopupMicros(packs: readonly TopupRow[], overages: readonly { month: string; micros: number }[], now: Date): number {
  const left = packs.map((pack) => ({ ...pack })).sort((a, b) => a.expires_at.localeCompare(b.expires_at));
  const current = now.toISOString().slice(0, 7);
  for (const { month, micros } of [...overages].sort((a, b) => a.month.localeCompare(b.month))) {
    if (month >= current) continue;
    let owed = micros;
    for (const pack of left) {
      // Only a pack that existed during that month and had not expired before it began can have paid for it.
      if (owed <= 0 || pack.created_at.slice(0, 7) > month || pack.expires_at.slice(0, 7) < month) continue;
      const take = Math.min(pack.micros, owed);
      pack.micros -= take;
      owed -= take;
    }
  }
  return left.reduce((sum, pack) => sum + (pack.expires_at > now.toISOString() ? pack.micros : 0), 0);
}

/**
 * Bought credits an org can spend this month on top of its plan. Records this month's plan allowance so a later
 * month can tell how much of the purchases this one used. `usageSql` counts plan-paid use only.
 */
export async function topupAllowanceMicros(db: D1Database, orgId: string, planMicros: number,
  monthUseMicros: (month: string) => Promise<number>, now = new Date()): Promise<number> {
  const packs = (await db.prepare("SELECT micros,created_at,expires_at FROM credit_topups WHERE org_id=? AND account=''").bind(orgId).all<TopupRow>()).results ?? [];
  if (!packs.length) return 0;
  const month = now.toISOString().slice(0, 7);
  await db.prepare("INSERT INTO credit_plan_months(org_id,month,plan_micros) VALUES(?,?,?) ON CONFLICT(org_id,month) DO UPDATE SET plan_micros=excluded.plan_micros")
    .bind(orgId, month, planMicros).run();
  const months = (await db.prepare("SELECT month,plan_micros FROM credit_plan_months WHERE org_id=? AND month<?").bind(orgId, month)
    .all<{ month: string; plan_micros: number }>()).results ?? [];
  const overages = await Promise.all(months.map(async (row) => ({ month: row.month, micros: Math.max(0, await monthUseMicros(row.month) - row.plan_micros) })));
  return remainingTopupMicros(packs, overages, now);
}

/** Save a paid top-up from a verified payment event. A redelivery or a wrong product or amount adds nothing. */
export async function recordCreditTopup(event: NormalizedBillingEvent, db: D1Database, env: TopupPlanIds, now = new Date()): Promise<boolean> {
  if (event.type !== "payment.success") return false;
  const orgId = String(event.metadata?.["org_id"] ?? "");
  const pack = CREDIT_TOPUP_PACKS.find((item) => String(item.credits) === String(event.metadata?.["credits"] ?? ""));
  if (!orgId || !pack || !event.providerEventId) return false;
  const planId = env[TOPUP_PLAN_ENV[pack.credits]!];
  if (!planId || event.variantOrPriceId !== planId || event.currency !== "USD" || !(event.amountCents >= pack.usd * 100)) {
    console.warn(JSON.stringify({ event: "credit_topup_rejected", tenant_id: orgId, credits: pack.credits }));
    return false;
  }
  const expires = new Date(now.getTime() + TOPUP_CREDIT_VALIDITY_DAYS * 86_400_000);
  // A signed-up person's purchase is theirs alone; without one the pack belongs to the organisation.
  const account = String(event.metadata?.["end_user_id"] ?? "");
  const result = await db.prepare("INSERT OR IGNORE INTO credit_topups(payment_id,org_id,account,micros,created_at,expires_at) VALUES(?,?,?,?,?,?)")
    .bind(event.providerEventId, orgId, account, pack.credits * 10_000, now.toISOString(), expires.toISOString()).run();
  return result.meta.changes > 0;
}
