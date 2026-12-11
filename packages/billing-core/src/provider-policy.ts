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

export interface PlanSpeedGateResult {
  /** Speed to forward, using today's convention: undefined means standard. */
  speed: Exclude<SpeedLevel, "standard"> | undefined;
  downgrade?: { requested: SpeedLevel; effective: "standard"; reason: string };
}

/**
 * Apply the plan speed policy to a requested speed. With the flag off this is today's behaviour: any plan may pick
 * any speed. With the flag on, the plan decides via providerRoutingFor and a downgrade is reported when it applies.
 */
export function applyPlanSpeedPolicy(input: { enabled: boolean; plan: string | null | undefined; requestedSpeed: unknown }): PlanSpeedGateResult {
  if (!input.enabled) {
    const speed = isSpeedLevel(input.requestedSpeed) && input.requestedSpeed !== "standard" ? input.requestedSpeed : undefined;
    return { speed: speed as PlanSpeedGateResult["speed"] };
  }
  const decision = providerRoutingFor({ plan: input.plan, requestedSpeed: input.requestedSpeed });
  const result: PlanSpeedGateResult = { speed: decision.speed === "standard" ? undefined : decision.speed };
  if (decision.downgraded) {
    result.downgrade = {
      requested: input.requestedSpeed as SpeedLevel,
      effective: "standard",
      reason: decision.reason ?? SPEED_CHOICE_UNAVAILABLE_REASON,
    };
  }
  return result;
}
