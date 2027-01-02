import { DEFAULT_WORKING_MODEL, evaluatePlanModelAccess, isPlatformPaidModel } from "@naelao/billing-core";
import type { OpenRouterModelCandidate } from "./openrouter-model-catalog.js";

export function resolveRunModel(explicitModel?: string | null, spaceModel?: string | null): string {
  return explicitModel ?? spaceModel ?? DEFAULT_WORKING_MODEL;
}

export function platformModelAllowedForCurrentPlan(
  model: string,
  evidence: OpenRouterModelCandidate,
  currentPlan: string | null | undefined,
  creditLimitsOn = false,
): boolean {
  if (evidence.payer !== "platform" || evidence.model !== model) return false;
  if (isPlatformPaidModel(currentPlan, model)) return true;
  const input = evidence.promptPriceUsdPerToken;
  const output = evidence.completionPriceUsdPerToken;
  if (input === undefined || output === undefined || !Number.isFinite(input) || !Number.isFinite(output) || input < 0 || output < 0) return false;
  return evaluatePlanModelAccess(currentPlan, model, { inUsdPer1M: input * 1_000_000, outUsdPer1M: output * 1_000_000 }, { creditLimitsOn }).allowed;
}

export async function recheckPlatformModelPlan(input: {
  fetchBilling: (request: Request) => Promise<Response>;
  headers: HeadersInit;
  spaceId: string;
  model: string;
  evidence: OpenRouterModelCandidate;
  creditLimitsOn?: boolean;
}): Promise<boolean> {
  // Asked twice: one failed billing request used to end a working run as "model_not_in_plan".
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await input.fetchBilling(new Request(`http://billing-worker/internal/usage/llm-tokens/check?space_id=${encodeURIComponent(input.spaceId)}`, { headers: input.headers }));
      if (!response.ok) continue;
      const body = await response.json() as { plan_tier?: unknown };
      return typeof body.plan_tier === "string" && platformModelAllowedForCurrentPlan(input.model, input.evidence, body.plan_tier, input.creditLimitsOn);
    } catch { /* the second attempt decides */ }
  }
  return false;
}
