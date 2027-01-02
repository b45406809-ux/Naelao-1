// Plan-tier feature gating, seat counting, per-tenant resource quotas

import type { PlanTier } from "@naelao/types";

export interface PlanLimits {
  readonly spaces: number;
  readonly seats: number;
  readonly kb_documents_per_space: number;
  readonly kb_storage_mb: number;
  /** The most one extension's own tables may hold before its screens can save no more. A draft number. */
  readonly extension_storage_mb: number;
  /** Published extension forms, and answers each one takes per day. Draft numbers. */
  readonly public_forms: number;
  /** Published members' sites per Space (draft numbers). */
  readonly member_sites: number;
  readonly public_form_daily_submissions: number;
  readonly monthly_sessions: number;
  readonly monthly_tokens: number;
  /** Maximum token allowance for one delegated worker session. Set to 10% of this plan's daily
   *  token quota; the normal daily/monthly quota reservation still limits aggregate parallel use. */
  readonly max_worker_tokens: number;
  readonly api_keys: number;
  readonly webhook_subscriptions: number;
  readonly custom_tools: boolean;
  readonly sse_streaming: boolean;
  readonly advanced_analytics: boolean;
  readonly sso: boolean;
  readonly audit_log_retention_days: number;
  /** §A1.26: monthly ceiling on Cloudflare infra credits (isolate/container wall-clock time +
   *  durable Workflow steps, converted via billing-core's infraTimeToCredits) — the compute-
   *  consumption counterpart to monthly_tokens, which only meters LLM usage. Same 1:20:200:2000
   *  tier ratio as monthly_tokens. */
  readonly monthly_infra_credits: number;
  /** Phase 4 (money): OPTIONAL daily/weekly ceilings on top of the monthly one — undefined means
   *  "no extra throttling beyond the monthly cap" (every tier below defines them; a future custom
   *  tier that omits them is not enforced on those windows). These exist to stop a single busy
   *  day/week from burning an entire month's allowance in one sitting, not to reduce the total a
   *  plan is entitled to — each is set generously relative to its own monthly figure. Initial
   *  values; tune against real usage the same way infraTimeToCredits' own rates are documented as
   *  needing tuning. Enforced by workers/billing/src/quota.ts's checkWindowedQuota, mirrored here
   *  (not imported from there) for the same reason monthly_tokens/QuotaLimits.maxMonthlyTokens are
   *  two independently-maintained copies today — see that file's own comment. */
  readonly daily_tokens?: number;
  readonly weekly_tokens?: number;
  /** Dictation (speech-to-text) caps in seconds of input audio per rolling window: hour = last 60 minutes,
   *  day = since 00:00 UTC, week = last 7 days. Enforced by workers/billing's STT reservation (mirrored in
   *  workers/billing/src/quota.ts PLAN_LIMITS; keep both in sync, a test asserts parity). The org's
   *  allow_quota_overage toggle turns a breach into a soft pass, same as tokens. */
  readonly stt_seconds_per_hour: number;
  readonly stt_seconds_per_day: number;
  readonly stt_seconds_per_week: number;
}

const PLAN_LIMITS: Record<PlanTier, PlanLimits> = {
  // owner 2026-12-02: every tier's token limits raised 50x once plan metering was enforced on project runs
  // (one ordinary agent task uses 60k-230k tokens; free previously allowed ~1 task a month).
  // owner 2026-12-20 ("increase the limit"): every tier's token windows and worker budget raised 2.5x when
  // one chat message grew from 10,000 characters to 128 KiB. A call's worst-case plan hold grew from about
  // 110k (102,400 request bytes + 8,000 output) to about 241k (+131,072 bytes of the person's own message),
  // about 2.2x; a free plan's 1M-token day refused a long-message request on staging after a few runs.
  free: {
    spaces: 3,
    seats: 1,
    kb_documents_per_space: 10,
    kb_storage_mb: 100,
    extension_storage_mb: 10,
    public_forms: 1,
    member_sites: 1,
    public_form_daily_submissions: 50,
    monthly_sessions: 500,
    monthly_tokens: 12_500_000,
    // owner 2026-12-01: one worker call is ~10k tokens; 2,000 blocked every free-plan worker. 20,000 still
    // ended every worker after two steps (live UI run 2026-12-02), so a worker may use the plan's monthly
    // token allowance; the monthly quota still caps total spend.
    // Kept at 10% of the free day (D24 rule) when the day doubled on 2026-12-20.
    max_worker_tokens: 500_000,
    api_keys: 2,
    webhook_subscriptions: 0,
    custom_tools: false,
    sse_streaming: false,
    advanced_analytics: false,
    sso: false,
    audit_log_retention_days: 7,
    monthly_infra_credits: 5_000,
    // owner 2026-12-20 (second staging refusal, same direction "increase the limit"): one live-test day of
    // planner runs with helpers used the 2.5M free day by mid-morning, at about 60k input tokens a call.
    daily_tokens: 5_000_000,
    weekly_tokens: 10_000_000,
    stt_seconds_per_hour: 300,
    stt_seconds_per_day: 900,
    stt_seconds_per_week: 2_400,
  },
  growth: {
    spaces: 25,
    seats: 5,
    kb_documents_per_space: 100,
    kb_storage_mb: 1_000,
    extension_storage_mb: 50,
    public_forms: 5,
    member_sites: 5,
    public_form_daily_submissions: 500,
    monthly_sessions: 10_000,
    monthly_tokens: 250_000_000,
    max_worker_tokens: 500_000,
    api_keys: 10,
    webhook_subscriptions: 5,
    custom_tools: true,
    sse_streaming: true,
    advanced_analytics: false,
    sso: false,
    audit_log_retention_days: 30,
    monthly_infra_credits: 100_000,
    daily_tokens: 25_000_000,
    weekly_tokens: 87_500_000,
    stt_seconds_per_hour: 1_800,
    stt_seconds_per_day: 7_200,
    stt_seconds_per_week: 28_800,
  },
  business: {
    spaces: 100,
    seats: 25,
    kb_documents_per_space: 1_000,
    kb_storage_mb: 10_000,
    extension_storage_mb: 100,
    public_forms: 20,
    member_sites: 20,
    public_form_daily_submissions: 2000,
    monthly_sessions: 100_000,
    monthly_tokens: 2_500_000_000,
    max_worker_tokens: 500_000,
    api_keys: 50,
    webhook_subscriptions: 25,
    custom_tools: true,
    sse_streaming: true,
    advanced_analytics: true,
    sso: true,
    audit_log_retention_days: 90,
    monthly_infra_credits: 1_000_000,
    daily_tokens: 250_000_000,
    weekly_tokens: 875_000_000,
    stt_seconds_per_hour: 7_200,
    stt_seconds_per_day: 28_800,
    stt_seconds_per_week: 144_000,
  },
  enterprise: {
    spaces: 1_000,
    seats: 9_999,
    kb_documents_per_space: 10_000,
    kb_storage_mb: 100_000,
    extension_storage_mb: 100,
    public_forms: 20,
    member_sites: 20,
    public_form_daily_submissions: 2000,
    monthly_sessions: 1_000_000,
    monthly_tokens: 25_000_000_000,
    max_worker_tokens: 5_000_000,
    api_keys: 200,
    webhook_subscriptions: 100,
    custom_tools: true,
    sse_streaming: true,
    advanced_analytics: true,
    sso: true,
    audit_log_retention_days: 365,
    monthly_infra_credits: 10_000_000,
    daily_tokens: 2_500_000_000,
    weekly_tokens: 8_750_000_000,
    stt_seconds_per_hour: 36_000,
    stt_seconds_per_day: 144_000,
    stt_seconds_per_week: 720_000,
  },
};

export function getPlanLimits(tier: PlanTier): Readonly<PlanLimits> {
  return Object.freeze(isPlanTier(tier) ? PLAN_LIMITS[tier] : PLAN_LIMITS.free);
}

export function isPlanTier(value: unknown): value is PlanTier {
  return typeof value === "string" && Object.hasOwn(PLAN_LIMITS, value);
}

/** Compare plan floors for deployment/catalogue products without guessing from plan names. */
export function isPlanTierAtLeast(plan: string, minimum: string): boolean {
  const order: Record<PlanTier, number> = { free: 0, growth: 1, business: 2, enterprise: 3 };
  const actual = isPlanTier(plan) ? plan : "free";
  const required = isPlanTier(minimum) ? minimum : minimum === "pro" ? "growth" : null;
  return required !== null && order[actual] >= order[required];
}

export function isFeatureAllowed(tier: PlanTier, feature: keyof PlanLimits): boolean {
  const limits = PLAN_LIMITS[tier];
  const val = limits[feature];
  if (typeof val === "boolean") return val;
  return (val as number) > 0;
}

/** A stored plan name as a tier, older names included. */
const asPlanTier = (name: string | null | undefined): PlanTier => isPlanTier(name ?? "") ? name as PlanTier : name === "starter" ? "growth" : name === "pro" ? "business" : "free";

type Subscription = { plan_tier: string | null; status: string | null; current_period_end: string | null } | null;

/** No subscription, or a cancelled one whose paid time has run out, is Free. */
const paidTier = (row: Subscription) => !row?.plan_tier || (row.status === "cancelled" && !(Date.parse(row.current_period_end ?? "") > Date.now())) ? "free" : row.plan_tier;

/** The plan a signed-up person pays for, else Free. */
export async function personPlanTier(db: D1Database, tenantId: string, endUserId: string): Promise<string> {
  return paidTier(await db.prepare(`SELECT s.plan_tier,s.status,s.current_period_end FROM product_user_subscriptions s JOIN products p ON p.id=s.product_id
      WHERE p.tenant_id=? AND s.end_user_id=? AND s.status IN ('active','trialing','cancelled','past_due') LIMIT 1`)
    .bind(tenantId, endUserId).first<Subscription>());
}

/**
 * The plan that applies. A product's signed-up person is on the plan they pay for, never the product
 * organisation's: the person asking (`userId`) if they are one, else the owner of the Space (`spaceId`) if that is
 * one, else the organisation. Pass only `spaceId` for a limit that belongs to the Space's account.
 * One query for a signed-up person, two otherwise.
 */
export async function payerTier(db: D1Database, tenantId: string, who: { userId?: string | null | undefined; spaceId?: string | null | undefined } = {}): Promise<PlanTier> {
  if (who.userId || who.spaceId) {
    const person = await db.prepare(`SELECT e.end_user_id AS person,s.plan_tier,s.status,s.current_period_end
        FROM product_end_users e JOIN products p ON p.id=e.product_space_id
        LEFT JOIN product_user_subscriptions s ON s.product_id=p.id AND s.end_user_id=e.end_user_id AND s.status IN ('active','trialing','cancelled','past_due')
        WHERE p.tenant_id=?1 AND e.end_user_id IN (?2,(SELECT created_by FROM spaces WHERE id=?3 AND tenant_id=?1))
        ORDER BY e.end_user_id=?2 DESC, s.plan_tier IS NULL LIMIT 1`)
      .bind(tenantId, who.userId ?? null, who.spaceId ?? null).first<NonNullable<Subscription> & { person?: string }>();
    if (typeof person?.person === "string") {
      return asPlanTier(paidTier(person));
    }
  }
  return new EntitlementsChecker(db).getTenantTier(tenantId);
}

export class EntitlementsChecker {
  constructor(private readonly db: D1Database) {}

  async getTenantTier(tenantId: string): Promise<PlanTier> {
    // `tenantId` here is the JWT claims' `tid` — which is the org id (see
    // NaelaoJwtClaims.tid's "tenantId (orgId)" comment in @naelao/types), not a Launchpad
    // business's `spaces.tenant_id`. The real table is `orgs` (infra/migrations/0002_orgs.sql).
    const row = await this.db.prepare(
      "SELECT plan_tier FROM orgs WHERE id = ?"
    ).bind(tenantId).first<{ plan_tier: string }>();
    return asPlanTier(row?.plan_tier);
  }

  async checkSpaceLimit(tenantId: string): Promise<void> {
    const tier = await this.getTenantTier(tenantId);
    const limits = getPlanLimits(tier);
    const row = await this.db.prepare(
      "SELECT COUNT(*) as count FROM spaces WHERE tenant_id = ? AND status != 'deleted'"
    ).bind(tenantId).first<{ count: number }>();
    if ((row?.count ?? 0) >= limits.spaces) {
      throw Object.assign(new Error(`Space limit reached (${limits.spaces}) for ${tier} plan`), { error_code: "quota_exceeded" });
    }
  }

  async checkSeatLimit(tenantId: string): Promise<void> {
    const tier = await this.getTenantTier(tenantId);
    const limits = getPlanLimits(tier);
    const row = await this.db.prepare(
      "SELECT COUNT(*) as count FROM users WHERE org_id = ? AND status = 'active'"
    ).bind(tenantId).first<{ count: number }>();
    if ((row?.count ?? 0) >= limits.seats) {
      throw Object.assign(new Error(`Seat limit reached (${limits.seats}) for ${tier} plan`), { error_code: "quota_exceeded" });
    }
  }

  async requireFeature(tenantId: string, feature: keyof PlanLimits): Promise<void> {
    const tier = await this.getTenantTier(tenantId);
    if (!isFeatureAllowed(tier, feature)) {
      throw Object.assign(new Error(`Feature '${String(feature)}' not available on ${tier} plan`), { error_code: "feature_not_available" });
    }
  }

  async getCurrentUsage(tenantId: string): Promise<{ tier: PlanTier; limits: PlanLimits; usage: Record<string, number> }> {
    const tier = await this.getTenantTier(tenantId);
    const limits = getPlanLimits(tier);
    const [spaces, seats, apiKeys] = await Promise.all([
      this.db.prepare("SELECT COUNT(*) as count FROM spaces WHERE tenant_id = ? AND status != 'deleted'").bind(tenantId).first<{ count: number }>(),
      this.db.prepare("SELECT COUNT(*) as count FROM users WHERE org_id = ? AND status = 'active'").bind(tenantId).first<{ count: number }>(),
      this.db.prepare("SELECT COUNT(*) as count FROM api_keys WHERE org_id = ? AND revoked_at IS NULL AND (expires_at IS NULL OR julianday(expires_at) > julianday('now'))").bind(tenantId).first<{ count: number }>(),
    ]);
    return {
      tier,
      limits,
      usage: {
        spaces: spaces?.count ?? 0,
        seats: seats?.count ?? 0,
        api_keys: apiKeys?.count ?? 0,
      },
    };
  }
}

export const EXECUTION_PROFILES = Object.freeze({
  lite: { cpuCores: 1 / 16, memoryMb: 256 },
  "standard-1": { cpuCores: .5, memoryMb: 4096 },
  "standard-2": { cpuCores: 1, memoryMb: 6144 },
  "standard-3": { cpuCores: 2, memoryMb: 8192 },
  "standard-4": { cpuCores: 4, memoryMb: 12288 },
});

/** Shared execution ceilings. Unknown plans fail to the lowest allowance. */
export function getExecutionLimits(plan: string) {
  const tier = plan.toLowerCase();
  const limits = tier === "enterprise" ? { maxProfile: "standard-4", concurrency: 25 }
    : tier === "business" || tier === "pro" ? { maxProfile: "standard-3", concurrency: 10 }
    : tier === "growth" || tier === "starter" ? { maxProfile: "standard-2", concurrency: 3 }
    : { maxProfile: "standard-1", concurrency: 1 };
  return Object.freeze({ ...limits, installedContainersPerWorkspace: limits.concurrency * 2 });
}

/** Authoritative plan check shared by runtime installation and execution admission. */
export function assertExecutionPlanResources(plan: string, requested: { cpuCores: number; memoryMb: number }): void {
  if (!Number.isFinite(requested.cpuCores) || requested.cpuCores <= 0 || !Number.isSafeInteger(requested.memoryMb) || requested.memoryMb <= 0)
    throw new Error("container_resources_invalid");
  const limits = getExecutionLimits(plan);
  const max = EXECUTION_PROFILES[limits.maxProfile as keyof typeof EXECUTION_PROFILES];
  if (!max || requested.cpuCores > max.cpuCores || requested.memoryMb > max.memoryMb)
    throw new Error("container_subscription_resource_limit");
}

// ---- Template runtime profiles (MS-51) ------------------------------------------------------
// A template may ask for a size profile of the Project's single DynamicSandboxDO container. These pure helpers
// are the one place that maps a size profile to a plan floor and a credit rate, so the Marketplace listing, the
// activation preview and the Agents allocation meter cannot disagree.

/** Provisioned disk per size profile (Cloudflare durable_object-policy instance types). */
export const EXECUTION_PROFILE_DISK_GB = Object.freeze({
  lite: 2, "standard-1": 8, "standard-2": 12, "standard-3": 16, "standard-4": 20,
} as const);
export type ExecutionProfileName = keyof typeof EXECUTION_PROFILES;
export const EXECUTION_PROFILE_NAMES = Object.freeze(Object.keys(EXECUTION_PROFILES) as ExecutionProfileName[]);
export function isExecutionProfileName(value: unknown): value is ExecutionProfileName {
  return typeof value === "string" && Object.hasOwn(EXECUTION_PROFILES, value);
}
const PROFILE_PLAN_ORDER = ["free", "growth", "business", "enterprise"] as const;
/** Lowest plan whose execution ceiling admits the size profile. */
export function minimumPlanForExecutionProfile(profile: ExecutionProfileName): typeof PROFILE_PLAN_ORDER[number] {
  const rank = EXECUTION_PROFILE_NAMES.indexOf(profile);
  for (const plan of PROFILE_PLAN_ORDER)
    if (EXECUTION_PROFILE_NAMES.indexOf(getExecutionLimits(plan).maxProfile as ExecutionProfileName) >= rank) return plan;
  return "enterprise";
}
/** Upper-bound provider allocation estimate (full CPU + provisioned RAM and disk, plus 15%). Naelao's published allocation tariff. */
export function executionProfileCreditsPerHour(profile: ExecutionProfileName): number {
  const size = EXECUTION_PROFILES[profile];
  return 3600 * (size.cpuCores * .000020 + size.memoryMb / 1024 * .0000025 + EXECUTION_PROFILE_DISK_GB[profile] * .00000007) * 115;
}
export type TemplateRuntimeAdmission =
  | { ok: true; sizeProfile: ExecutionProfileName; minimumPlan: string; creditsPerHour: number }
  | { ok: false; reason: "size_below_image_minimum" | "plan_required"; sizeProfile: ExecutionProfileName; minimumPlan: string; creditsPerHour: number };
/** Admission for a template-declared size on a tenant plan. The image must already be an eligible approved profile. */
export function admitTemplateRuntimeSize(input: { plan: string; sizeProfile?: ExecutionProfileName | undefined; imageMinimumProfile: ExecutionProfileName }): TemplateRuntimeAdmission {
  const sizeProfile = input.sizeProfile ?? input.imageMinimumProfile;
  const base = { sizeProfile, minimumPlan: minimumPlanForExecutionProfile(sizeProfile), creditsPerHour: executionProfileCreditsPerHour(sizeProfile) };
  const names = EXECUTION_PROFILE_NAMES;
  if (names.indexOf(sizeProfile) < names.indexOf(input.imageMinimumProfile)) return { ok: false, reason: "size_below_image_minimum", ...base };
  if (!isPlanTierAtLeast(input.plan, base.minimumPlan)) return { ok: false, reason: "plan_required", ...base };
  return { ok: true, ...base };
}
