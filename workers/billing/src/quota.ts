// G-D04: Quota checking and enforcement using CF KV as cache with D1 fallback
import { MICROS_PER_CREDIT, planCreditAllowanceMicros } from "@naelao/billing-core";
import { topupAllowanceMicros } from "./credit-topups.js";
import { getPlanLimits } from "@naelao/entitlements";
import { creditRoomMicros, extraUsage, takeFromTopups } from "./extra-usage.js";
import { CHAT_SHARE_WITH_SCHEDULES, usageWindows, type UsageWindow as PlanWindow } from "./usage-windows.js";
import type { PlanTier } from "@naelao/types";

export interface QuotaLimits {
  maxSpaces: number;
  maxKbDocs: number;
  maxApiCallsPerMonth: number;
  // Monthly LLM token usage across a tenant's Space Assistants and projects. Numbers match
  // @naelao/entitlements' PLAN_LIMITS.monthly_tokens exactly so the
  // two systems agree on what each tier is entitled to.
  maxMonthlyTokens: number;
  // §A1.26: the same builder-Space-Assistant scoping as maxMonthlyTokens, but for Cloudflare
  // infra consumption (isolate/container/workflow-step credits, billing-core's
  // infraTimeToCredits) rather than LLM tokens. Numbers match @naelao/entitlements'
  // PLAN_LIMITS.monthly_infra_credits exactly — keep both in sync in the same commit.
  maxMonthlyInfraCredits: number;
  // Phase 4 (money): optional day/week ceilings on top of the monthly one — see
  // @naelao/entitlements' matching daily_tokens/weekly_tokens field for why these exist and why
  // it's a second, independently-maintained copy of the same numbers (same precedent as every
  // other field in this type). Undefined = no extra throttling on that window; every tier below
  // sets them.
  maxDailyTokens?: number;
  maxWeeklyTokens?: number;
  /** Dictation caps (seconds of audio). Mirrors @naelao/entitlements stt_seconds_per_hour/day/week. */
  maxSttSecondsPerHour: number;
  maxSttSecondsPerDay: number;
  maxSttSecondsPerWeek: number;
  /** Set when CREDIT_LIMITS_ENABLED: AI use is then limited by this month's money, not by token windows. */
  monthlyCreditMicros?: number;
  /** D10.M11, NEW_PRICING_ENABLED: container, browser and search use come out of the same credits as AI use. */
  countsAllUsage?: boolean;
  /** D10.M11.2: when set, these two windows limit use and no monthly limit does. */
  windows?: PlanWindow[];
  /** The part of each window this caller may use (M11.6). */
  windowShare?: number;
  /** How far past a full window bought credits may carry this caller (M11.3). */
  creditRoomMicros?: number;
}

/**
 * Billing-only caps that @naelao/entitlements has no field for (org-wide KB document count and monthly API
 * calls, used by the /billing quota display). Every other limit below is derived from entitlements so the
 * two tables cannot drift; add new shared limits there, not here.
 */
const BILLING_ONLY_LIMITS: Record<PlanTier, { maxKbDocs: number; maxApiCallsPerMonth: number }> = {
  free: { maxKbDocs: 0, maxApiCallsPerMonth: 0 },
  growth: { maxKbDocs: 1_000, maxApiCallsPerMonth: 100_000 },
  business: { maxKbDocs: 10_000, maxApiCallsPerMonth: 1_000_000 },
  enterprise: { maxKbDocs: 999_999, maxApiCallsPerMonth: 999_999_999 },
};

function limitsFromEntitlements(tier: PlanTier): QuotaLimits {
  const e = getPlanLimits(tier);
  return {
    maxSpaces: e.spaces,
    maxKbDocs: BILLING_ONLY_LIMITS[tier].maxKbDocs,
    maxApiCallsPerMonth: BILLING_ONLY_LIMITS[tier].maxApiCallsPerMonth,
    maxMonthlyTokens: e.monthly_tokens,
    maxMonthlyInfraCredits: e.monthly_infra_credits,
    ...(e.daily_tokens !== undefined ? { maxDailyTokens: e.daily_tokens } : {}),
    ...(e.weekly_tokens !== undefined ? { maxWeeklyTokens: e.weekly_tokens } : {}),
    maxSttSecondsPerHour: e.stt_seconds_per_hour,
    maxSttSecondsPerDay: e.stt_seconds_per_day,
    maxSttSecondsPerWeek: e.stt_seconds_per_week,
  };
}

export const PLAN_LIMITS: Record<string, QuotaLimits> = {
  free: limitsFromEntitlements("free"),
  growth: limitsFromEntitlements("growth"),
  business: limitsFromEntitlements("business"),
  enterprise: limitsFromEntitlements("enterprise"),
};

/** A plan's limits. With `creditLimits`, AI use is held to the plan's monthly credits (money). */
export function planQuotaLimits(planTier: string, creditLimits: boolean, allUsage = false): QuotaLimits {
  const limits = PLAN_LIMITS[planTier] ?? PLAN_LIMITS.free!;
  return creditLimits ? { ...limits, monthlyCreditMicros: planCreditAllowanceMicros(planTier), ...(allUsage ? { countsAllUsage: true } : {}) } : limits;
}

/** The plan a signed-up person has paid for (the same rule as their Space limit), else Free. */
export async function personPlanTier(db: D1Database, orgId: string, endUserId: string): Promise<string> {
  const row = await db.prepare(`SELECT s.plan_tier,s.status,s.current_period_end FROM product_user_subscriptions s JOIN products p ON p.id=s.product_id
      WHERE p.tenant_id=? AND s.end_user_id=? AND s.status IN ('active','trialing','cancelled','past_due') LIMIT 1`)
    .bind(orgId, endUserId).first<{ plan_tier: string; status: string; current_period_end: string | null }>();
  if (!row || (row.status === "cancelled" && !(Date.parse(row.current_period_end ?? "") > Date.now()))) return "free";
  return row.plan_tier;
}

/** Plan limits with the credits an org bought added. A product's signed-up person spends only the plan's. */
export async function creditLimitsFor(db: D1Database, orgId: string, planTier: string, creditLimits: boolean, scope?: QuotaScope, newPricing?: NewPricingUse): Promise<QuotaLimits> {
  // A product's signed-up person pays for their own plan; they never take the organisation's.
  const tier = creditLimits && scope && "person" in scope ? await personPlanTier(db, orgId, scope.person) : planTier;
  const allUsage = newPricing !== undefined;
  const limits = planQuotaLimits(tier, creditLimits, allUsage);
  if (creditLimits && newPricing) {
    const person = scope && "person" in scope ? scope.person : "";
    const scheduled = newPricing.runId?.startsWith("scheduled-job:") ?? false;
    // A product's signed-up people do not spend the organisation's credits.
    return { ...limits, creditRoomMicros: person ? 0 : creditRoomMicros(await extraUsage(db, orgId)),
      windows: await usageWindows(db, orgId, person, tier, newPricing.open),
      windowShare: !scheduled && await hasActiveSchedule(db, orgId, scope) ? CHAT_SHARE_WITH_SCHEDULES : 1 };
  }
  if (limits.monthlyCreditMicros === undefined || (scope && "person" in scope)) return limits;
  const filter = scopeFilter(orgId, scope);
  const bought = await topupAllowanceMicros(db, orgId, limits.monthlyCreditMicros, async (month) => {
    const row = await db.prepare(`SELECT COALESCE(SUM(${chargeSql(allUsage)}),0) AS used FROM usage_events WHERE org_id=?${filter.sql} AND ${planUsagePredicate(allUsage)} AND substr(recorded_at,1,7)=?`)
      .bind(orgId, ...filter.bindings, month).first<{ used: number }>();
    return row?.used ?? 0;
  });
  return { ...limits, monthlyCreditMicros: limits.monthlyCreditMicros + bought };
}

/** Price assumed for a token that has no price yet: 1 micro-USD (US$1 per million), above the included models. */
export const UNPRICED_TOKEN_MICROS = 1;
/** One credit is US$0.01. */
const CREDIT_MICROS = 10_000;
const chargeSql = (allUsage: boolean) => allUsage
  ? `COALESCE(charge_micros,quantity*CASE WHEN event_type='infra_credits' THEN ${CREDIT_MICROS} ELSE ${UNPRICED_TOKEN_MICROS} END)`
  : `COALESCE(charge_micros,quantity*${UNPRICED_TOKEN_MICROS})`;
/** Money already used this month, then money on hold. A decision credit is US$0.0001, so 100 micro-USD. */
const usedMicrosSql = (scope = "", allUsage = false) => `COALESCE((SELECT SUM(${chargeSql(allUsage)}) FROM usage_events WHERE org_id=?${scope} AND ${planUsagePredicate(allUsage)} AND recorded_at>=datetime('now','start of month')),0)`;
const modelHeldSql = (scope: string) => `COALESCE((SELECT SUM(COALESCE(max_charge_micros,estimated_tokens*${UNPRICED_TOKEN_MICROS})) FROM llm_token_reservations WHERE org_id=?${scope} AND status='held' AND run_id NOT LIKE 'stt:%' AND julianday(expires_at)>julianday('now') AND created_at>=datetime('now','start of month')),0) + COALESCE((SELECT SUM(max_credits*100) FROM decision_call_reservations WHERE org_id=?${scope} AND status IN ('held','uncertain') AND created_at>=datetime('now','start of month')),0)`;
/** Cloud computer time and paid provider calls still running. */
const computeHeldSql = (scope: string) => `COALESCE((SELECT SUM(credits*${CREDIT_MICROS}) FROM workflow_budget_reservations WHERE org_id=?${scope} AND status='held' AND julianday(expires_at)>julianday('now')),0) + COALESCE((SELECT SUM(credits*${CREDIT_MICROS}) FROM managed_service_credit_reservations WHERE org_id=?${scope} AND (status='uncertain' OR (status='held' AND (expires_at IS NULL OR julianday(expires_at)>julianday('now'))))),0)`;
const heldMicrosSql = (scope = "", allUsage = false) => allUsage ? `${modelHeldSql(scope)} + ${computeHeldSql(scope)}` : modelHeldSql(scope);
/** How many times heldMicrosSql needs the org and scope bindings. */
const heldTables = (allUsage: boolean) => allUsage ? 4 : 2;

/** Use of one window's included usage: charged since it started, less what bought credits paid, plus holds. */
const usedSinceSql = (scope: string) => `COALESCE((SELECT SUM(${chargeSql(true)}-COALESCE(credit_micros,0)) FROM usage_events WHERE org_id=?${scope} AND ${planUsagePredicate(true)} AND recorded_at>=? AND julianday(recorded_at)>=julianday(?)),0)`;
const sinceBindings = (start: string) => [start.slice(0, 10), start];

/** Under the new pricing: how much of each window this caller has used and may use. */
export async function getWindowUse(db: D1Database, orgId: string, limits: QuotaLimits, scope?: QuotaScope): Promise<Array<PlanWindow & { usedMicros: number; openMicros: number }>> {
  const filter = scopeFilter(orgId, scope);
  const bound = [orgId, ...filter.bindings];
  return Promise.all((limits.windows ?? []).map(async window => {
    const row = await db.prepare(`SELECT ${usedSinceSql(filter.sql)} + ${heldMicrosSql(filter.sql, true)} AS used`)
      .bind(...bound, ...sinceBindings(window.start), ...Array.from({ length: heldTables(true) }, () => bound).flat()).first<{ used: number }>();
    return { ...window, usedMicros: Math.ceil(row?.used ?? 0), openMicros: Math.floor(window.limitMicros * (limits.windowShare ?? 1)) };
  }));
}

/** The window that stops a request of this size: the one that refills last. */
export function fullWindow<T extends { usedMicros: number; openMicros: number; resetsAt: string }>(windows: T[], requestMicros: number, creditRoom = 0): T | undefined {
  return windows.filter(window => window.usedMicros + Math.max(requestMicros, 1) > window.openMicros + creditRoom)
    .sort((a, b) => b.resetsAt.localeCompare(a.resetsAt))[0];
}

/**
 * After a use is recorded: take from bought credits whatever of it went past a full window. The window keeps only
 * the included part, so credits never move a plan limit. Does nothing without the owner's switch and limit.
 */
export async function drawCredits(db: D1Database, orgId: string, usageEventId: string, planTier: string): Promise<number> {
  const event = await db.prepare(`SELECT ${chargeSql(true)} AS charge,originator_user_id,run_id FROM usage_events
      WHERE id=? AND org_id=? AND ${planUsagePredicate(true)} AND credit_micros IS NULL`)
    .bind(usageEventId, orgId).first<{ charge: number; originator_user_id: string | null; run_id: string | null }>();
  if (!event || !(event.charge > 0)) return 0;
  const scope = await quotaScope(db, orgId, event.originator_user_id);
  if (scope && "person" in scope) return 0;
  const limits = await creditLimitsFor(db, orgId, planTier, true, scope, { open: false, runId: event.run_id ?? undefined });
  if (!limits.creditRoomMicros) return 0;
  // The window's use includes this event, and holds still open are not spent yet.
  const filter = scopeFilter(orgId, scope);
  let past = 0;
  for (const window of limits.windows ?? []) {
    const row = await db.prepare(`SELECT ${usedSinceSql(filter.sql)} AS used`)
      .bind(orgId, ...filter.bindings, ...sinceBindings(window.start)).first<{ used: number }>();
    past = Math.max(past, (row?.used ?? 0) - Math.floor(window.limitMicros * (limits.windowShare ?? 1)));
  }
  const wanted = Math.min(Math.ceil(event.charge), Math.ceil(past), limits.creditRoomMicros);
  if (wanted <= 0) return 0;
  // Claimed on the event first, so a repeated delivery takes nothing more.
  const claimed = await db.prepare("UPDATE usage_events SET credit_micros=? WHERE id=? AND org_id=? AND credit_micros IS NULL")
    .bind(wanted, usageEventId, orgId).run();
  return claimed.meta.changes ? takeFromTopups(db, orgId, wanted) : 0;
}

export const windowUsedUpMessage = (kind: "5h" | "week") => kind === "week" ? "This week's usage is used up" : "The 5-hour usage is used up";

/** Money used and held this month, in micro-USD, for refusal messages and displays. */
export async function getPlanCreditUse(db: D1Database, orgId: string, scope?: QuotaScope, allUsage = false): Promise<{ usedMicros: number; heldMicros: number }> {
  const filter = scopeFilter(orgId, scope);
  const bound = [orgId, ...filter.bindings];
  const row = await db.prepare(`SELECT ${usedMicrosSql(filter.sql, allUsage)} AS used, ${heldMicrosSql(filter.sql, allUsage)} AS held`)
    .bind(...bound, ...Array.from({ length: heldTables(allUsage) }, () => bound).flat()).first<{ used: number; held: number }>();
  return { usedMicros: Math.ceil(row?.used ?? 0), heldMicros: Math.ceil(row?.held ?? 0) };
}

/** The single definition of which usage_events count against the LLM plan meter. Both the admission
 *  gate (llmReservationAdmission, and the reserve route in index.ts) and the displayed meter
 *  (getUsageForWindow) interpolate this, so the two cannot drift (D10.8.5). Legacy rows always count;
 *  schema-v2 rows count only when they were charged to the plan. */
export const LLM_PLAN_USAGE_PREDICATE = "event_type IN ('llm_tokens','decision_tokens') AND (schema_version<2 OR payer_kind='plan_quota')";

const planUsagePredicate = (allUsage: boolean) => allUsage
  ? `((${LLM_PLAN_USAGE_PREDICATE}) OR (event_type IN ('infra_credits','web_search') AND (schema_version<2 OR payer_kind IN ('plan_quota','platform','unknown'))))`
  : LLM_PLAN_USAGE_PREDICATE;

/** What a caller asks under the new pricing. `open` starts the 5-hour window, as a real use does. */
export interface NewPricingUse { open: boolean; runId?: string | undefined }

async function hasActiveSchedule(db: D1Database, orgId: string, scope: QuotaScope | undefined): Promise<boolean> {
  const who = !scope ? { sql: "", bindings: [] as string[] } : "person" in scope
    ? { sql: " AND COALESCE(owner_user_id,created_by_user_id)=?", bindings: [scope.person] }
    : { sql: ` AND (COALESCE(owner_user_id,created_by_user_id) IS NULL OR COALESCE(owner_user_id,created_by_user_id) NOT IN (${PRODUCT_PEOPLE_SQL}))`, bindings: [orgId] };
  const row = await db.prepare(`SELECT 1 AS found FROM scheduled_jobs WHERE tenant_id=? AND enabled=1 AND status='active'${who.sql} LIMIT 1`)
    .bind(orgId, ...who.bindings).first<{ found: number }>();
  return !!row;
}

/** Whose usage a limit counts. A product's signed-up people each have the plan's allowance to themselves; everyone
 *  else in the organisation (builders, system runs) shares the organisation's, which their usage is left out of.
 *  No scope: the organisation has no product users and everything counts against it. */
export type QuotaScope = { person: string } | { others: true };

/** The product as a whole still stops here, so that unlimited sign-ups cannot mean unlimited spend. */
export const PRODUCT_CEILING_FACTOR = 100;

export const PRODUCT_PEOPLE_SQL = "SELECT e.end_user_id FROM product_end_users e JOIN products p ON p.id=e.product_space_id WHERE p.tenant_id=?";

export async function quotaScope(db: D1Database, orgId: string, originatorUserId: string | null | undefined): Promise<QuotaScope | undefined> {
  const found = await db.prepare(`SELECT 1 AS found, MAX(e.end_user_id = ?) AS mine FROM product_end_users e
      JOIN products p ON p.id=e.product_space_id WHERE p.tenant_id=?`)
    .bind(originatorUserId ?? "", orgId).first<{ found: number; mine: number | null }>()
    // Unreadable: count the whole organisation, the stricter limit.
    .catch(() => null);
  if (found?.mine) return { person: originatorUserId! };
  return found?.mine === 0 ? { others: true } : undefined;
}

/** Whether a request may run past its limit. With credit limits on, the organisation's `allow_quota_overage`
 *  covers its own use only: a signed-up person goes over only if listed in `overagePeople` (comma-separated ids),
 *  otherwise one flag on the product's organisation would lift the limit for everyone who signs up. */
export function overageFor(orgOverage: boolean, scope: QuotaScope | undefined, creditLimits: boolean, overagePeople = ""): boolean {
  if (!creditLimits || !scope || !("person" in scope)) return orgOverage;
  return overagePeople.split(",").map(id => id.trim()).includes(scope.person);
}

/** The extra condition a scope puts on usage and holds, and the value it binds. */
function scopeFilter(orgId: string, scope: QuotaScope | undefined): { sql: string; bindings: string[] } {
  if (!scope) return { sql: "", bindings: [] };
  return "person" in scope
    ? { sql: " AND originator_user_id=?", bindings: [scope.person] }
    : { sql: ` AND (originator_user_id IS NULL OR originator_user_id NOT IN (${PRODUCT_PEOPLE_SQL}))`, bindings: [orgId] };
}

/** SQL gate fragments for atomically admitting an estimated LLM request beside real usage and
 * unexpired holds. Values are returned separately so the caller can append them to the D1 INSERT. */
export function llmReservationAdmission(orgId: string, estimatedTokens: number, limits: QuotaLimits, allowOverage: boolean, useDailyRollup = false, scope?: QuotaScope, requestMicros = estimatedTokens * UNPRICED_TOKEN_MICROS): { predicate: string; bindings: Array<string | number> } {
  if (allowOverage) return { predicate: "1=1", bindings: [] };
  if (limits.monthlyCreditMicros !== undefined) {
    const filter = scopeFilter(orgId, scope);
    const bound = [orgId, ...filter.bindings];
    const all = limits.countsAllUsage === true;
    if (limits.windows) {
      const share = limits.windowShare ?? 1;
      const predicates: string[] = [];
      const bindings: Array<string | number> = [];
      for (const window of limits.windows) {
        predicates.push(`? + ${usedSinceSql(filter.sql)} + ${heldMicrosSql(filter.sql, true)} <= ?`);
        bindings.push(requestMicros, ...bound, ...sinceBindings(window.start), ...Array.from({ length: heldTables(true) }, () => bound).flat(), Math.floor(window.limitMicros * share) + (limits.creditRoomMicros ?? 0));
      }
      if (scope) {
        predicates.push(`? + ${usedMicrosSql("", true)} <= ?`);
        bindings.push(requestMicros, orgId, limits.monthlyCreditMicros * PRODUCT_CEILING_FACTOR);
      }
      return { predicate: predicates.join(" AND "), bindings };
    }
    const predicates = [`? + ${usedMicrosSql(filter.sql, all)} + ${heldMicrosSql(filter.sql, all)} <= ?`];
    const bindings: Array<string | number> = [requestMicros, ...bound, ...Array.from({ length: heldTables(all) }, () => bound).flat(), limits.monthlyCreditMicros];
    if (scope) {
      predicates.push(`? + ${usedMicrosSql("", all)} <= ?`);
      bindings.push(requestMicros, orgId, limits.monthlyCreditMicros * PRODUCT_CEILING_FACTOR);
    }
    return { predicate: predicates.join(" AND "), bindings };
  }
  const windows: Array<{ kind: "day" | "week" | "month"; start: string; limit: number | undefined }> = [
    { kind: "day", start: "datetime('now','start of day')", limit: limits.maxDailyTokens },
    { kind: "week", start: "datetime('now','-7 days')", limit: limits.maxWeeklyTokens },
    { kind: "month", start: "datetime('now','start of month')", limit: limits.maxMonthlyTokens },
  ].filter((window): window is { kind: "day" | "week" | "month"; start: string; limit: number } => typeof window.limit === "number" && window.limit > 0);
  const filter = scopeFilter(orgId, scope);
  // The rollup tables do not record who asked, so a scoped count reads the events themselves.
  const rollup = useDailyRollup && !scope;
  const bindings: Array<string | number> = [];
  const predicates = windows.map(window => {
    bindings.push(estimatedTokens);
    const weekHourEnd = "CASE WHEN strftime('%M:%S',datetime('now','-7 days'))='00:00' THEN strftime('%Y-%m-%d %H:00:00',datetime('now','-7 days')) ELSE strftime('%Y-%m-%d %H:00:00',datetime('now','-7 days','+1 hour')) END";
    const usage = rollup
      ? window.kind === "week"
        ? `COALESCE((SELECT SUM(total_quantity) FROM usage_quota_hourly WHERE org_id=? AND event_type IN ('llm_tokens','decision_tokens') AND usage_hour>=(${weekHourEnd})),0) + COALESCE((SELECT SUM(quantity) FROM usage_events WHERE org_id=? AND event_type IN ('llm_tokens','decision_tokens') AND recorded_at>=strftime('%Y-%m-%dT%H:%M:%fZ',${window.start}) AND recorded_at<strftime('%Y-%m-%dT%H:00:00.000Z',${weekHourEnd}) AND (schema_version<2 OR payer_kind='plan_quota')),0) + COALESCE((SELECT SUM(quantity) FROM usage_events WHERE org_id=? AND event_type IN ('llm_tokens','decision_tokens') AND recorded_at>=${window.start} AND recorded_at<(${weekHourEnd}) AND (schema_version<2 OR payer_kind='plan_quota')),0)`
        : `COALESCE((SELECT SUM(total_quantity) FROM usage_quota_daily WHERE org_id=? AND event_type IN ('llm_tokens','decision_tokens') AND usage_day>=date('now',${window.kind === "day" ? "'start of day'" : "'start of month'"})),0)`
      : `COALESCE((SELECT SUM(quantity) FROM usage_events WHERE org_id=?${filter.sql} AND ${LLM_PLAN_USAGE_PREDICATE} AND recorded_at>=${window.start}),0)`;
    const events = rollup && window.kind === "week" ? [orgId, orgId, orgId] : [orgId, ...filter.bindings];
    bindings.push(...events, orgId, ...filter.bindings, orgId, ...filter.bindings, window.limit as number);
    return `? + ${usage} + COALESCE((SELECT SUM(estimated_tokens) FROM llm_token_reservations WHERE org_id=?${filter.sql} AND status='held' AND julianday(expires_at)>julianday('now') AND created_at>=${window.start}),0) + COALESCE((SELECT SUM(max_tokens) FROM decision_call_reservations WHERE org_id=?${filter.sql} AND status IN ('held','uncertain') AND created_at>=${window.start}),0) <= ?`;
  });
  if (scope && limits.maxMonthlyTokens > 0) {
    bindings.push(estimatedTokens, orgId, limits.maxMonthlyTokens * PRODUCT_CEILING_FACTOR);
    predicates.push(`? + COALESCE((SELECT SUM(quantity) FROM usage_events WHERE org_id=? AND ${LLM_PLAN_USAGE_PREDICATE} AND recorded_at>=datetime('now','start of month')),0) <= ?`);
  }
  return { predicate: predicates.length ? predicates.join(" AND ") : "1=1", bindings };
}

type QuotaMetric = "spaces" | "kb_docs" | "api_calls" | "llm_tokens" | "infra_credits";

/** KV key format: quota:{orgId}:{metric} */
function kvKey(orgId: string, metric: QuotaMetric): string {
  return `quota:${orgId}:${metric}`;
}

/** Phase 4 (money): the day/week-scoped sibling of kvKey — quota:{orgId}:{metric}:{window}. Kept
 *  separate from kvKey rather than folding a window param into it: every existing caller of
 *  kvKey/getCurrentUsage means "monthly" implicitly, and this avoids silently changing what those
 *  call sites cache under. */
function kvWindowKey(orgId: string, metric: WindowedMetric, window: UsageWindow): string {
  return `quota:${orgId}:${metric}:${window}`;
}

/** TTL for KV quota cache entries — 5 minutes */
const QUOTA_TTL_SECONDS = 300;

/**
 * Get current usage for a metric.
 * Tries KV cache first (TTL 300s); falls back to a D1 count query.
 * KV is eventually consistent (~60s) — acceptable for soft quota enforcement,
 * NOT suitable for rate limiting.
 */
async function getCurrentUsage(
  kv: KVNamespace,
  db: D1Database,
  orgId: string,
  metric: QuotaMetric
): Promise<number> {
  const key = kvKey(orgId, metric);

  // Try cache first
  const cached = await kv.get(key, "text");
  if (cached !== null) {
    const parsed = Number.parseInt(cached, 10);
    if (!Number.isNaN(parsed)) return parsed;
  }

  // Cache miss — query D1
  let count = 0;
  switch (metric) {
    case "spaces": {
      const row = await db
        .prepare(
          "SELECT COUNT(*) as cnt FROM spaces WHERE tenant_id = ? AND status = 'active'"
        )
        .bind(orgId)
        .first<{ cnt: number }>();
      count = row?.cnt ?? 0;
      break;
    }
    case "kb_docs": {
      const row = await db
        .prepare(
          "SELECT COUNT(*) as cnt FROM kb_documents WHERE tenant_id = ? AND status = 'indexed'"
        )
        .bind(orgId)
        .first<{ cnt: number }>();
      count = row?.cnt ?? 0;
      break;
    }
    case "api_calls": {
      const row = await db
        .prepare(
          `SELECT COALESCE(SUM(quantity), 0) as cnt
           FROM usage_events
           WHERE org_id = ?
             AND event_type = 'api_call'
             AND recorded_at >= datetime('now', 'start of month')`
        )
        .bind(orgId)
        .first<{ cnt: number }>();
      count = row?.cnt ?? 0;
      break;
    }
    case "llm_tokens": {
      const row = await db
        .prepare(
          `SELECT COALESCE(SUM(quantity), 0) as cnt
           FROM usage_events
           WHERE org_id = ?
             AND event_type IN ('llm_tokens','decision_tokens')
             AND (schema_version < 2 OR payer_kind = 'plan_quota')
             AND recorded_at >= datetime('now', 'start of month')`
        )
        .bind(orgId)
        .first<{ cnt: number }>();
      count = row?.cnt ?? 0;
      break;
    }
    case "infra_credits": {
      const row = await db
        .prepare(
          `SELECT COALESCE(SUM(quantity), 0) as cnt
           FROM usage_events
           WHERE org_id = ?
             AND event_type = 'infra_credits'
             AND (schema_version < 2 OR payer_kind IN ('plan_quota','platform','unknown'))
             AND recorded_at >= datetime('now', 'start of month')`
        )
        .bind(orgId)
        .first<{ cnt: number }>();
      count = row?.cnt ?? 0;
      break;
    }
  }

  // Populate cache with the fresh value
  // Only a cache: KV refuses a second write to a key within a second, and that must not fail the check.
  await kv.put(key, String(count), { expirationTtl: QUOTA_TTL_SECONDS }).catch(() => {});
  return count;
}

/**
 * Check whether an org is within quota for a given metric.
 * Returns {allowed, current, limit}.
 */
export async function checkQuota(
  kv: KVNamespace,
  db: D1Database,
  orgId: string,
  metric: QuotaMetric,
  planTier: string
): Promise<{ allowed: boolean; current: number; limit: number }> {
  const limits = PLAN_LIMITS[planTier] ?? {
    maxSpaces: 0,
    maxKbDocs: 0,
    maxApiCallsPerMonth: 0,
    maxMonthlyTokens: 0,
    maxMonthlyInfraCredits: 0, maxSttSecondsPerHour: 0, maxSttSecondsPerDay: 0, maxSttSecondsPerWeek: 0,
  };

  let limit: number;
  switch (metric) {
    case "spaces":
      limit = limits.maxSpaces;
      break;
    case "kb_docs":
      limit = limits.maxKbDocs;
      break;
    case "api_calls":
      limit = limits.maxApiCallsPerMonth;
      break;
    case "llm_tokens":
      limit = limits.maxMonthlyTokens;
      break;
    case "infra_credits":
      limit = limits.maxMonthlyInfraCredits;
      break;
  }

  const current = await getCurrentUsage(kv, db, orgId, metric);
  return { allowed: current < limit, current, limit };
}

/**
 * F12: this used to be a KV read-modify-write (get -> parseInt -> put(value + delta)) — not
 * atomic, so concurrent calls for the same org/metric can lose increments (classic
 * read-then-write race). It also used a sliding `expirationTtl` on every write, so an org with
 * continuous traffic could keep resetting its own cache's TTL forward indefinitely and never
 * naturally fall back to a fresh D1 read — turning a bounded ~300s staleness window into
 * potentially unbounded drift under sustained load.
 *
 * `getCurrentUsage`'s D1 fallback is already correct and atomic in the way that matters here —
 * it's a live `COUNT`/`SUM` aggregate over the authoritative rows (`spaces`, `kb_documents`,
 * `usage_events`), not an accumulator that could itself drift. So instead of maintaining a
 * second, independently-incremented number that has to somehow stay in sync with that
 * aggregate, this just invalidates the cache on every usage event — the next `checkQuota` call
 * is forced back through the real aggregate query instead of trusting a number nothing can
 * prove is still correct. Trades one extra D1 read per post-cache-miss quota check for
 * eliminating the race entirely.
 */
export async function recordUsageEvent(
  kv: KVNamespace,
  orgId: string,
  metric: QuotaMetric
): Promise<void> {
  // KV refuses a second write to a key within a second. The entry then expires by itself; the recorded use stands.
  const drop = (key: string) => kv.delete(key).catch(() => {});
  const deletes = [drop(kvKey(orgId, metric))];
  // Phase 4 (money): also drop the day/week windowed cache entries for this metric so
  // checkWindowedQuota is forced back through a fresh D1 read too, not just the monthly one.
  if (metric === "api_calls" || metric === "llm_tokens" || metric === "infra_credits") {
    deletes.push(
      drop(kvWindowKey(orgId, metric, "day")),
      drop(kvWindowKey(orgId, metric, "week")),
      drop(kvWindowKey(orgId, metric, "month"))
    );
  }
  await Promise.all(deletes);
}

/**
 * Invalidate quota KV cache for an org (call after space/doc deletion or plan change).
 */
export async function invalidateQuotaCache(
  kv: KVNamespace,
  orgId: string
): Promise<void> {
  const metrics: QuotaMetric[] = ["spaces", "kb_docs", "api_calls", "llm_tokens", "infra_credits"];
  const windowedMetrics: WindowedMetric[] = ["api_calls", "llm_tokens", "infra_credits"];
  const windows: UsageWindow[] = ["day", "week", "month"];
  await Promise.all([
    ...metrics.map((m) => kv.delete(kvKey(orgId, m)).catch(() => {})),
    ...windowedMetrics.flatMap((m) => windows.map((w) => kv.delete(kvWindowKey(orgId, m, w)).catch(() => {}))),
  ]);
}

/** §A1.27: a "usage_events"-backed metric — the only ones a day/week/month rollup makes sense
 *  for (spaces/kb_docs are point-in-time counts, not accumulating events). */
type WindowedMetric = "api_calls" | "llm_tokens" | "infra_credits";
type UsageWindow = "day" | "week" | "month";

const WINDOW_SQL: Record<UsageWindow, string> = {
  day: "datetime('now', 'start of day')",
  week: "datetime('now', '-7 days')",
  month: "datetime('now', 'start of month')",
};

/** Uncached — direct D1 aggregate for one (metric, window) pair. Deliberately bypasses the KV
 *  cache `getCurrentUsage` uses for the monthly gate check: this feeds a usage DISPLAY (the
 *  context-usage UI), not an enforcement decision, so a moment of extra D1 load in exchange for
 *  never showing a builder a stale number is the right tradeoff here — unlike the monthly gate,
 *  which intentionally tolerates ~300s staleness to avoid a D1 read on every single run. */
async function getUsageForWindow(
  db: D1Database,
  orgId: string,
  metric: WindowedMetric,
  window: UsageWindow
): Promise<number> {
  // The displayed LLM plan meter must describe the same events as llmReservationAdmission:
  // legacy rows count, while schema-v2 plan usage counts only plan_quota events. Include decision
  // tokens too, since admission reserves and charges those against the same plan allowance.
  const eventFilter = metric === "llm_tokens" ? LLM_PLAN_USAGE_PREDICATE : "event_type = ?";
  const bindings = metric === "llm_tokens" ? [orgId] : [orgId, metric];
  const row = await db
    .prepare(
      `SELECT COALESCE(SUM(quantity), 0) as cnt
       FROM usage_events
       WHERE org_id = ?
         AND ${eventFilter}
         AND recorded_at >= ${WINDOW_SQL[window]}`
    )
    .bind(...bindings)
    .first<{ cnt: number }>();
  return row?.cnt ?? 0;
}

export interface UsageWindowSummary {
  used: number;
  limit: number;
}

/**
 * §A1.27: day/week/month usage for a metric. Originally every window was reported against the
 * SAME monthly plan-tier limit ("there's no separate daily/weekly plan allowance") — Phase 4
 * (money) added real ones (QuotaLimits.maxDailyTokens/maxWeeklyTokens), so this now reports each
 * window against ITS OWN real ceiling when one exists, falling back to the monthly figure for a
 * window/metric that has no dedicated cap (api_calls has none; infra_credits has none yet either
 * — only llm_tokens does today). llm_tokens is the metric the context-window UI actually needs;
 * infra_credits/api_calls reuse the same shape for completeness.
 */
export async function getUsageSummary(
  db: D1Database,
  orgId: string,
  metric: WindowedMetric,
  planTier: string
): Promise<{ daily: UsageWindowSummary; weekly: UsageWindowSummary; monthly: UsageWindowSummary }> {
  const limits = PLAN_LIMITS[planTier] ?? {
    maxSpaces: 0, maxKbDocs: 0, maxApiCallsPerMonth: 0, maxMonthlyTokens: 0, maxMonthlyInfraCredits: 0, maxSttSecondsPerHour: 0, maxSttSecondsPerDay: 0, maxSttSecondsPerWeek: 0,
  };
  const monthlyLimit =
    metric === "llm_tokens" ? limits.maxMonthlyTokens
    : metric === "infra_credits" ? limits.maxMonthlyInfraCredits
    : limits.maxApiCallsPerMonth;
  const dailyLimit = metric === "llm_tokens" ? (limits.maxDailyTokens ?? monthlyLimit) : monthlyLimit;
  const weeklyLimit = metric === "llm_tokens" ? (limits.maxWeeklyTokens ?? monthlyLimit) : monthlyLimit;

  const [daily, weekly, monthly] = await Promise.all([
    getUsageForWindow(db, orgId, metric, "day"),
    getUsageForWindow(db, orgId, metric, "week"),
    getUsageForWindow(db, orgId, metric, "month"),
  ]);
  return {
    daily: { used: daily, limit: dailyLimit },
    weekly: { used: weekly, limit: weeklyLimit },
    monthly: { used: monthly, limit: monthlyLimit },
  };
}

/** Phase 4 (money): the enforcement counterpart to getUsageSummary above — checkQuota only ever
 *  checked the monthly ceiling; this also checks day/week when the tier defines one, KV-cached
 *  per window with the same TTL/staleness tradeoff checkQuota's own monthly cache already accepts
 *  (a gate decision, not a UI number — unlike getUsageForWindow above, which stays uncached on
 *  purpose). Returns the FIRST breached window (day checked before week before month, though for
 *  a coherent set of tier numbers day/week/month are each proportionally tighter so day will
 *  almost always be the one that actually fires first in practice).
 *
 *  `allowOverage` is an org's own `orgs.allow_quota_overage` flag (Phase 4): when true, a real
 *  breach still reports `allowed: true` with `overage: true` set, instead of blocking — real
 *  usage keeps being recorded into usage_events exactly as it always has, this only changes
 *  whether enforceRunGates refuses the run over it. NOT metered billing — see the migration
 *  comment on allow_quota_overage for why that's deliberate. */
async function getCurrentUsageForWindow(
  kv: KVNamespace,
  db: D1Database,
  orgId: string,
  metric: WindowedMetric,
  window: UsageWindow
): Promise<number> {
  const key = kvWindowKey(orgId, metric, window);
  const cached = await kv.get(key, "text");
  if (cached !== null) {
    const parsed = Number.parseInt(cached, 10);
    if (!Number.isNaN(parsed)) return parsed;
  }
  const count = await getUsageForWindow(db, orgId, metric, window);
  // Only a cache: KV refuses a second write to a key within a second, and that must not fail the check.
  await kv.put(key, String(count), { expirationTtl: QUOTA_TTL_SECONDS }).catch(() => {});
  return count;
}

export interface WindowedQuotaResult {
  allowed: boolean;
  current: number;
  limit: number;
  window: UsageWindow;
  overage?: boolean;
}

export async function checkWindowedQuota(
  kv: KVNamespace,
  db: D1Database,
  orgId: string,
  metric: WindowedMetric,
  planTier: string,
  allowOverage = false,
  creditLimits = false
): Promise<WindowedQuotaResult> {
  if (creditLimits && metric === "llm_tokens") {
    // Credits, not tokens: `current` and `limit` are whole credits for the month.
    // No caller is named here, so it is the organisation's own use: signed-up people each have their own allowance.
    const scope = await quotaScope(db, orgId, null);
    const current = Math.ceil((await getPlanCreditUse(db, orgId, scope)).usedMicros / MICROS_PER_CREDIT);
    const limit = Math.floor((await creditLimitsFor(db, orgId, planTier, true, scope)).monthlyCreditMicros! / MICROS_PER_CREDIT);
    if (current >= limit) return { allowed: allowOverage, current, limit, window: "month", ...(allowOverage ? { overage: true } : {}) };
    return { allowed: true, current, limit, window: "month" };
  }
  const limits = PLAN_LIMITS[planTier] ?? {
    maxSpaces: 0, maxKbDocs: 0, maxApiCallsPerMonth: 0, maxMonthlyTokens: 0, maxMonthlyInfraCredits: 0, maxSttSecondsPerHour: 0, maxSttSecondsPerDay: 0, maxSttSecondsPerWeek: 0,
  };
  const limitForWindow = (window: UsageWindow): number | undefined => {
    if (metric !== "llm_tokens") {
      // No dedicated daily/weekly ceiling exists for api_calls/infra_credits yet — only monthly.
      return window === "month"
        ? metric === "infra_credits" ? limits.maxMonthlyInfraCredits : limits.maxApiCallsPerMonth
        : undefined;
    }
    if (window === "day") return limits.maxDailyTokens;
    if (window === "week") return limits.maxWeeklyTokens;
    return limits.maxMonthlyTokens;
  };

  const windows: UsageWindow[] = ["day", "week", "month"];
  const applicable = windows.filter((w) => limitForWindow(w) !== undefined);
  const usages = await Promise.all(applicable.map((w) => getCurrentUsageForWindow(kv, db, orgId, metric, w)));

  for (let i = 0; i < applicable.length; i++) {
    const window = applicable[i]!;
    const limit = limitForWindow(window)!;
    const current = usages[i]!;
    if (current >= limit) {
      return { allowed: allowOverage, current, limit, window, ...(allowOverage ? { overage: true } : {}) };
    }
  }

  // Nothing breached — report the monthly figure (every existing caller's headline number).
  const monthlyIdx = applicable.indexOf("month");
  const monthlyCurrent = monthlyIdx >= 0 ? usages[monthlyIdx]! : await getCurrentUsageForWindow(kv, db, orgId, metric, "month");
  return { allowed: true, current: monthlyCurrent, limit: limitForWindow("month") ?? 0, window: "month" };
}

// ── Dictation (speech-to-text) caps ─────────────────────────────────────────────────────────────
// Seconds of input audio per org in a rolling hour, since 00:00 UTC, and a rolling week. Real usage is
// `usage_events` rows with event_type 'stt_seconds' (written by the STT settle route); live holds are
// `llm_token_reservations` rows whose run_id starts with 'stt:' (estimated_tokens carries SECONDS for those rows).
export type SttWindow = "hour" | "day" | "week";
const STT_WINDOW_START: Record<SttWindow, string> = {
  hour: "datetime('now','-1 hour')",
  day: "datetime('now','start of day')",
  week: "datetime('now','-7 days')",
};
export function sttWindowLimits(limits: QuotaLimits): Record<SttWindow, number> {
  return { hour: limits.maxSttSecondsPerHour, day: limits.maxSttSecondsPerDay, week: limits.maxSttSecondsPerWeek };
}
const sttUsedSql = (window: SttWindow, scope = "") => `COALESCE((SELECT SUM(quantity) FROM usage_events WHERE org_id=?${scope} AND event_type='stt_seconds' AND recorded_at>=${STT_WINDOW_START[window]}),0) + COALESCE((SELECT SUM(estimated_tokens) FROM llm_token_reservations WHERE org_id=?${scope} AND status='held' AND run_id LIKE 'stt:%' AND julianday(expires_at)>julianday('now') AND created_at>=${STT_WINDOW_START[window]}),0)`;

/** SQL gate for atomically holding `seconds` of dictation beside real usage and live holds in every window. */
export function sttReservationAdmission(orgId: string, seconds: number, limits: QuotaLimits, allowOverage: boolean, scope?: QuotaScope): { predicate: string; bindings: Array<string | number> } {
  if (allowOverage) return { predicate: "1=1", bindings: [] };
  const bindings: Array<string | number> = [];
  const caps = sttWindowLimits(limits);
  const filter = scopeFilter(orgId, scope);
  const predicates = (["hour", "day", "week"] as const).map((window) => {
    bindings.push(seconds, orgId, ...filter.bindings, orgId, ...filter.bindings, caps[window]);
    return `? + ${sttUsedSql(window, filter.sql)} <= ?`;
  });
  return { predicate: predicates.join(" AND "), bindings };
}

export interface SttUsageSummary { window: SttWindow; used: number; limit: number; remaining: number }
/** Display / error detail: per-window seconds used (settled plus held) and the plan cap. Uncached on purpose. */
export async function getSttUsageSummary(db: D1Database, orgId: string, planTier: string): Promise<SttUsageSummary[]> {
  const caps = sttWindowLimits(PLAN_LIMITS[planTier] ?? PLAN_LIMITS.free!);
  const out: SttUsageSummary[] = [];
  for (const window of ["hour", "day", "week"] as const) {
    const row = await db.prepare(`SELECT ${sttUsedSql(window)} AS used`).bind(orgId, orgId).first<{ used: number }>();
    const used = Math.round(row?.used ?? 0);
    out.push({ window, used, limit: caps[window], remaining: Math.max(0, caps[window] - used) });
  }
  return out;
}
