export type PlanTier = "FREE" | "STARTER" | "PRO" | "ENTERPRISE";

export interface PlanConfiguration {
  tier: PlanTier;
  monthlyPriceUsd: number;
  monthlyCredits: number;
  maxParallelWorkers: number;
  byokOnly: boolean;
}

/**
 * The shared plans (owner, 2026-12-31): Free, Growth (STARTER here) and Business (PRO here), the same for every
 * template. Templates are sold separately. `monthlyCredits` (1 credit = US$0.01 of AI use at provider cost plus
 * margin) limits AI use when the billing worker has CREDIT_LIMITS_ENABLED; capacity limits come from
 * @naelao/entitlements.
 */
export const PLANS: Readonly<Record<PlanTier, PlanConfiguration>> = Object.freeze({
  FREE: { tier: "FREE", monthlyPriceUsd: 0, monthlyCredits: 300, maxParallelWorkers: 1, byokOnly: false },
  STARTER: { tier: "STARTER", monthlyPriceUsd: 29, monthlyCredits: 1_500, maxParallelWorkers: 1, byokOnly: false },
  PRO: { tier: "PRO", monthlyPriceUsd: 99, monthlyCredits: 6_000, maxParallelWorkers: 8, byokOnly: false },
  ENTERPRISE: { tier: "ENTERPRISE", monthlyPriceUsd: 299, monthlyCredits: 15_000, maxParallelWorkers: 32, byokOnly: false },
});

export function normalizePlanTier(value: string | null | undefined): PlanTier {
  const tier = value?.toUpperCase();
  if (tier === "PRO" || tier === "BUSINESS") return "PRO";
  if (tier === "ENTERPRISE") return "ENTERPRISE";
  if (tier === "STARTER" || tier === "GROWTH") return "STARTER";
  return "FREE";
}

export function clampPlanParallelism(plan: string, requested: number): number {
  const safeRequested = Number.isFinite(requested) ? Math.max(1, Math.floor(requested)) : 1;
  return Math.min(safeRequested, PLANS[normalizePlanTier(plan)].maxParallelWorkers);
}

/** A plan's monthly AI-use allowance in micro-USD (the unit of `usage_events.charge_micros`). */
export function planCreditAllowanceMicros(plan: string | null | undefined): number {
  return PLANS[normalizePlanTier(plan)].monthlyCredits * 10_000;
}

export const DEFAULT_TASK_ESCROW_CREDITS = 30;
export const PERSONAL_DAILY_BUDGET_USD = Object.freeze({ minimum: 3, maximum: 5 });

export function assertTaskEscrow(requestedCredits: number, availableCredits: number): number {
  if (!Number.isFinite(requestedCredits) || requestedCredits <= 0) throw new Error("Task escrow must be positive");
  const hold = Math.ceil(requestedCredits);
  if (!Number.isFinite(availableCredits) || availableCredits < hold) throw new Error("task_credit_escrow_exceeded: approval required");
  return hold;
}
