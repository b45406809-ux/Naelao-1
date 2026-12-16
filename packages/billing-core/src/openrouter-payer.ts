import { chargeMicrosFromProviderCost, providerCostMicrosFromUsd } from "./rate-card.js";

/**
 * Who pays for an OpenRouter call: Naelao's platform key (metered against the org's plan) or the
 * Space's own BYOK key (no platform charge). Pure and dependency-free; the agents worker calls it
 * once per run and records the answer (`payer`) in usage records.
 *
 * Owner decision 2026-11-30 (option A + toggle):
 *  - a plan's curated models run on the platform key by default;
 *  - models outside the plan's list need a BYOK key (as before);
 *  - the Space toggle "Use my own OpenRouter key" forces BYOK for every OpenRouter call.
 *
 * "In the plan's list" means the plan's own ten OR any lower plan's ten, so upgrading never takes
 * a model away (the free default GLM 5.3 Flash stays platform-paid on every plan).
 *
 * Owner decision 2026-11-30 (later, "All models" must work without a key): a paid plan's extra
 * models (outside its ten, within the plan's price ceiling, see `evaluatePlanModelAccess`) also run
 * on the platform key when the Space has no BYOK key, metered at the live catalog price. A Space
 * that has its own key still uses it for extras. Free plans have no extras.
 */
import {
  CATALOG_PLANS, OPENROUTER_MODEL_PREFIX, PLAN_CATALOG_SNAPSHOT, PLAN_EXTRA_MODEL_BLEND_CAP_USD_PER_1M,
  isInPlanOrLowerCatalog, normalizeCatalogPlan, planModelCatalog, type PlanCatalogModel,
} from "./openrouter-plan-catalog.js";

export type OpenRouterPayer = "platform" | "byok";

/** Usage-record rate card version for platform-paid OpenRouter calls priced from the snapshot. */
export const OPENROUTER_PLAN_CATALOG_RATE_CARD = `openrouter-plan-catalog:${PLAN_CATALOG_SNAPSHOT}`;

/** Paid plans may run models outside their ten (within the plan's price ceiling) on the platform key. */
export function planAllowsPlatformExtraModels(plan: string | null | undefined): boolean {
  return PLAN_EXTRA_MODEL_BLEND_CAP_USD_PER_1M[normalizeCatalogPlan(plan)] > 0;
}

/** True when the platform key may serve `model` for `plan` (the plan's ten or a lower plan's ten). */
export function isPlatformPaidModel(plan: string | null | undefined, model: string): boolean {
  if (!model.startsWith(OPENROUTER_MODEL_PREFIX)) return false;
  return isInPlanOrLowerCatalog(plan, model);
}

export interface PlatformModelPricing {
  inputUsdPerToken: number;
  outputUsdPerToken: number;
  contextLength: number;
  rateCardVersion: string;
  label: string;
}

/**
 * Fallback per-token price when a response carries no provider cost. The cheapest-endpoint floor is
 * NOT a usable price: routing excludes 4-bit endpoints and orders by price among the rest, and on
 * staging GLM 5.3 Flash landed on an endpoint at ~$0.1125/$0.375 per 1M against a $0.0356/$0.0815
 * floor — 3-4x undercharging. The list price plus headroom covers the non-floor endpoints routing
 * actually uses; the normal path bills OpenRouter's reported `usage.cost` instead (see usdCostToCredits).
 */
export const PLATFORM_FALLBACK_PRICE_HEADROOM = 1.1;
export const OPENROUTER_PLAN_FALLBACK_RATE_CARD = `openrouter-list-x1.1:${PLAN_CATALOG_SNAPSHOT}`;

export interface DeferredOpenRouterPriceInput {
  /** Receipt from `usage.cost` or the authenticated generation API. */
  usageCostUsd?: number | undefined;
  inputTokens: number;
  outputTokens: number;
  /** Already includes the 1.1 fallback headroom and any model-specific price floor. */
  inputUsdPerToken?: number | undefined;
  outputUsdPerToken?: number | undefined;
  missingSince: number;
  now: number;
  maxChargeMicros: number;
}

export type DeferredOpenRouterPrice =
  | { state: "pending" }
  | { state: "review"; reason: "list_price_unavailable" | "reservation_cap_unavailable" }
  | { state: "settle"; chargeMicros: number; providerCostMicros?: number; priceStatus: "priced" | "estimated"; capped: boolean };

/** Apply provider receipt first; use list price only after the 24-hour reconciliation window. */
export function resolveDeferredOpenRouterPrice(input: DeferredOpenRouterPriceInput): DeferredOpenRouterPrice {
  const { inputTokens, outputTokens, maxChargeMicros, now, missingSince } = input;
  const tokens = inputTokens + outputTokens;
  if (!Number.isSafeInteger(inputTokens) || inputTokens < 0 || !Number.isSafeInteger(outputTokens) || outputTokens < 0
    || !Number.isSafeInteger(tokens) || !Number.isSafeInteger(now) || !Number.isSafeInteger(missingSince)) {
    throw new RangeError("usage bounds are invalid");
  }
  if (tokens === 0) return { state: "review", reason: "reservation_cap_unavailable" };
  if (!Number.isSafeInteger(maxChargeMicros) || maxChargeMicros < 1) return { state: "review", reason: "reservation_cap_unavailable" };
  if (input.usageCostUsd !== undefined) {
    const providerCostMicros = providerCostMicrosFromUsd(input.usageCostUsd);
    const rawCharge = chargeMicrosFromProviderCost(input.usageCostUsd);
    const capped = rawCharge > maxChargeMicros;
    return { state: "settle", chargeMicros: Math.min(rawCharge, maxChargeMicros), providerCostMicros,
      priceStatus: capped ? "estimated" : "priced", capped };
  }
  if (now < missingSince + 24 * 60 * 60_000) return { state: "pending" };
  const { inputUsdPerToken, outputUsdPerToken } = input;
  if (typeof inputUsdPerToken !== "number" || !Number.isFinite(inputUsdPerToken) || inputUsdPerToken < 0
    || typeof outputUsdPerToken !== "number" || !Number.isFinite(outputUsdPerToken) || outputUsdPerToken < 0) {
    return { state: "review", reason: "list_price_unavailable" };
  }
  const estimatedUsd = inputTokens * inputUsdPerToken + outputTokens * outputUsdPerToken;
  // Non-negativity clamp only (turns -0 into 0); there is deliberately no one-micro floor.
  const rawCharge = Math.max(0, Math.ceil(estimatedUsd * 1_000_000 - 1e-9));
  const capped = rawCharge > maxChargeMicros;
  return { state: "settle", chargeMicros: Math.min(rawCharge, maxChargeMicros), priceStatus: "estimated", capped };
}

/** Per-token fallback price (list × headroom, never below the floor) for a curated platform model. */
export function platformModelPricing(model: string): PlatformModelPricing | undefined {
  let hit: PlanCatalogModel | undefined;
  for (const plan of CATALOG_PLANS) {
    hit = planModelCatalog(plan).find((entry) => entry.model === model);
    if (hit) break;
  }
  if (!hit) return undefined;
  const perToken = (list: number, floor: number) => Math.max(list * PLATFORM_FALLBACK_PRICE_HEADROOM, floor) / 1_000_000;
  return {
    inputUsdPerToken: perToken(hit.listInUsdPer1M, hit.floorInUsdPer1M),
    outputUsdPerToken: perToken(hit.listOutUsdPer1M, hit.floorOutUsdPer1M),
    contextLength: hit.contextLength,
    rateCardVersion: OPENROUTER_PLAN_FALLBACK_RATE_CARD,
    label: hit.label,
  };
}

export interface OpenRouterPayerInput {
  model: string;
  /** The plan that pays: the Space's owning organization's plan tier. */
  plan: string | null | undefined;
  /** Space setting "Use my own OpenRouter key (BYOK)". */
  useOwnKey: boolean;
  /** An active BYOK OpenRouter key exists in the Space vault. */
  hasByokKey: boolean;
  /** The agents worker has OPENROUTER_API_KEY configured. */
  platformKeyConfigured: boolean;
  /** Overrides "is `model` in the plan's list" for catalogs other than the chat ten (the STT catalog). */
  inPlan?: boolean;
  /** The plan admits extra (outside-the-ten) models; the caller still checks the price ceiling. */
  extraModelAllowed?: boolean;
}

export type OpenRouterPayerDecision =
  | { ok: true; payer: OpenRouterPayer; reason: "toggle_byok" | "plan_model_platform" | "plan_extra_model_platform" | "byok_outside_plan" | "byok_platform_key_unavailable" }
  | { ok: false; error_code: "byok_toggle_requires_key" | "byok_key_required" | "platform_key_unavailable"; message: string };

export function resolveOpenRouterPayer(input: OpenRouterPayerInput): OpenRouterPayerDecision {
  if (input.useOwnKey) {
    return input.hasByokKey
      ? { ok: true, payer: "byok", reason: "toggle_byok" }
      : { ok: false, error_code: "byok_toggle_requires_key",
        message: "\"Use my own OpenRouter key\" is on but this Space has no OpenRouter key. Add a key in Space settings or turn the setting off." };
  }
  const inPlan = input.inPlan ?? isPlatformPaidModel(input.plan, input.model);
  if (inPlan && input.platformKeyConfigured) return { ok: true, payer: "platform", reason: "plan_model_platform" };
  if (input.hasByokKey) return { ok: true, payer: "byok", reason: inPlan ? "byok_platform_key_unavailable" : "byok_outside_plan" };
  if (!inPlan && input.extraModelAllowed && input.platformKeyConfigured) return { ok: true, payer: "platform", reason: "plan_extra_model_platform" };
  return inPlan
    ? { ok: false, error_code: "platform_key_unavailable", message: "Naelao's model connection for this plan is temporarily unavailable. Try again shortly or add your own OpenRouter key in Space settings." }
    : { ok: false, error_code: "byok_key_required", message: "This model is outside your plan's included models. Add your own OpenRouter key in Space settings to use it, or choose one of the included models." };
}
