/**
 * Provider policy — which speed tier a run may use on each plan, and the OpenRouter routing it gets.
 *
 * Pure functions only: callers decide whether the PLAN_PROVIDER_POLICY_ENABLED flag applies.
 */
import { normalizeCatalogPlan, type CatalogPlan } from "./openrouter-plan-catalog.js";
import { DEFAULT_SPEED, isSpeedLevel, openRouterRoutingForSpeed, type SpeedLevel } from "./speed.js";

export interface PlanSpeedRule {
  canPickSpeed: boolean;
}

/** Owner decision 2026-12-11: free and growth always run at Standard; business and enterprise may pick any speed. */
export const PLAN_SPEED_POLICY: Readonly<Record<CatalogPlan, PlanSpeedRule>> = {
  free: { canPickSpeed: false },
  growth: { canPickSpeed: false },
  business: { canPickSpeed: true },
  enterprise: { canPickSpeed: true },
};

export const SPEED_CHOICE_UNAVAILABLE_REASON = "Speed choice is available on Business and Enterprise plans.";

export interface ProviderRoutingDecision {
  routing: ReturnType<typeof openRouterRoutingForSpeed>;
  speed: SpeedLevel;
  downgraded: boolean;
  reason?: string;
}

/** Resolve the speed a run may use and the OpenRouter routing for it. Never upgrades a request. */
export function providerRoutingFor(input: { plan: string | null | undefined; requestedSpeed?: unknown }): ProviderRoutingDecision {
  const plan = normalizeCatalogPlan(input.plan);
  const requested: SpeedLevel = isSpeedLevel(input.requestedSpeed) ? input.requestedSpeed : DEFAULT_SPEED;

  if (PLAN_SPEED_POLICY[plan].canPickSpeed) {
    return { routing: openRouterRoutingForSpeed(requested), speed: requested, downgraded: false };
  }

  const downgraded = requested !== DEFAULT_SPEED;
  const decision: ProviderRoutingDecision = {
    routing: openRouterRoutingForSpeed(DEFAULT_SPEED),
    speed: DEFAULT_SPEED,
    downgraded,
  };
  if (downgraded) decision.reason = SPEED_CHOICE_UNAVAILABLE_REASON;
  return decision;
}
