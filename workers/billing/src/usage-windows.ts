/** D10.M11.2 and M11.6: usage refills on a 5-hour and a weekly window. Numbers are a first draft. */
import { planCreditAllowanceMicros } from "@naelao/billing-core";

const HOUR_MS = 3_600_000;
const FIVE_HOURS_MS = 5 * HOUR_MS;
const WEEK_MS = 7 * 24 * HOUR_MS;
/** What chats may use of each window while the account has an active schedule; the rest waits for scheduled runs. */
export const CHAT_SHARE_WITH_SCHEDULES = 0.8;

export interface UsageWindow { kind: "5h" | "week"; start: string; resetsAt: string; limitMicros: number }

/** A week is a fifth of the plan's monthly credits, and a 5-hour window a quarter of a week. */
export function windowLimitMicros(planTier: string): { fiveHours: number; week: number } {
  const week = Math.floor(planCreditAllowanceMicros(planTier) / 5);
  return { fiveHours: Math.floor(week / 4), week };
}

const parseUtc = (value: string): number => Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(value) ? value : `${value.replace(" ", "T")}Z`);

/** The week holding `now`: weeks start on days 1, 8, 15, 22 and 29 of each monthly period counted from the
 *  anchor's day of the month, and the last one ends with the period. */
export function usageWeek(anchor: string, now: number): { start: number; end: number } {
  const parsed = parseUtc(anchor);
  const a = new Date(Number.isFinite(parsed) ? parsed : 0);
  const startOf = (year: number, month: number) => Date.UTC(year, month,
    Math.min(a.getUTCDate(), new Date(Date.UTC(year, month + 1, 0)).getUTCDate()), a.getUTCHours(), a.getUTCMinutes(), a.getUTCSeconds());
  const today = new Date(now);
  let month = today.getUTCMonth();
  if (startOf(today.getUTCFullYear(), month) > now) month -= 1;
  const periodStart = startOf(today.getUTCFullYear(), month);
  const start = periodStart + Math.floor((now - periodStart) / WEEK_MS) * WEEK_MS;
  return { start, end: Math.min(start + WEEK_MS, startOf(today.getUTCFullYear(), month + 1)) };
}

/** The billing date, or for a Free account the day it was made. */
async function billingAnchor(db: D1Database, orgId: string, account: string): Promise<string> {
  const row = account
    ? await db.prepare(`SELECT COALESCE(CASE WHEN s.plan_tier!='free' THEN s.current_period_end END, e.first_seen_at) AS at
        FROM product_end_users e JOIN products p ON p.id=e.product_space_id
        LEFT JOIN product_user_subscriptions s ON s.product_id=p.id AND s.end_user_id=e.end_user_id
        WHERE p.tenant_id=? AND e.end_user_id=? LIMIT 1`).bind(orgId, account).first<{ at: string | null }>()
    : await db.prepare(`SELECT COALESCE((SELECT current_period_start FROM subscriptions WHERE org_id=? AND plan_tier!='free'),
        (SELECT created_at FROM orgs WHERE id=?)) AS at`).bind(orgId, orgId).first<{ at: string | null }>();
  return row?.at ?? new Date().toISOString();
}

/** The account's two current windows. With `open`, a first use after the last 5-hour window ended starts a new one.
 *  The anchor is kept from the first use, so that a change of plan keeps the dates. */
export async function usageWindows(db: D1Database, orgId: string, account: string, planTier: string, open: boolean, now = Date.now()): Promise<UsageWindow[]> {
  const read = () => db.prepare("SELECT anchor_at,five_started_at FROM account_usage_windows WHERE org_id=? AND account=?")
    .bind(orgId, account).first<{ anchor_at: string; five_started_at: string | null }>();
  const running = (startedAt: string | null | undefined) => !!startedAt && now - parseUtc(startedAt) < FIVE_HOURS_MS;
  let row = await read();
  const anchor = row?.anchor_at ?? await billingAnchor(db, orgId, account);
  if (open && !running(row?.five_started_at)) {
    const startedAt = new Date(now).toISOString();
    await db.prepare(`INSERT INTO account_usage_windows(org_id,account,anchor_at,five_started_at) VALUES(?,?,?,?)
      ON CONFLICT(org_id,account) DO UPDATE SET five_started_at=excluded.five_started_at
      WHERE account_usage_windows.five_started_at IS NULL OR julianday(account_usage_windows.five_started_at)<=julianday(excluded.five_started_at,'-5 hours')`)
      .bind(orgId, account, anchor, startedAt).run();
    row = await read();
  }
  const fiveStart = running(row?.five_started_at) ? parseUtc(row!.five_started_at!) : now;
  const week = usageWeek(anchor, now);
  const limits = windowLimitMicros(planTier);
  const iso = (time: number) => new Date(time).toISOString();
  return [
    { kind: "5h", start: iso(fiveStart), resetsAt: iso(fiveStart + FIVE_HOURS_MS), limitMicros: limits.fiveHours },
    { kind: "week", start: iso(week.start), resetsAt: iso(week.end), limitMicros: limits.week },
  ];
}
