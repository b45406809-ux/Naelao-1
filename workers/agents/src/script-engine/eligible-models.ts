/**
 * Eligible worker model set (pure, no I/O). Spec: naelao-context-cost-routing-spec §4.1.
 *
 * The planner is never routed (R6): `eligibleModels` returns `pinned` unchanged for role
 * "planner" and runs no checks. Callers keep using the planner's pinned model as-is.
 */
import {
  evaluatePlanModelAccess,
  isInPlanCatalog,
  singleTierSchedule,
  validatePriceSchedule,
  worstCaseRequestMicroUsd,
  type PriceSchedule,
} from "@naelao/billing-core";
import { isOpenRouterPlannerCandidate, type OpenRouterModelCandidate } from "../shared/openrouter-model-catalog.js";

export type ExclusionReason =
  | "payer_mismatch"
  | "not_in_worker_pool"
  | "evidence_stale"
  | "missing_modality"
  | "missing_parameter"
  | "window_too_small"
  | "price_unknown"
  | "over_inherited_budget"
  | "over_price_ceiling";

export interface EligibleModel {
  model: string;
  schedule: PriceSchedule;
  windowTokens: number;
  worstCaseMicroUsd: number;
}

export interface Exclusion {
  model: string;
  reason: ExclusionReason;
}

export type EligibleCandidate = OpenRouterModelCandidate & { priceSchedule?: PriceSchedule };

export interface EligibleModelsInput {
  role: "planner" | "worker";
  plan: string | null | undefined;
  payer: "platform" | "byok";
  pinnedModel: string;
  candidates: EligibleCandidate[];
  need: { modalities: string[]; parameters: string[]; contextTokens: number; maxOutputTokens: number };
  inheritedBudgetMicroUsd: number;
  priceCeiling?: { inUsdPerToken: number; outUsdPerToken: number };
  now: number;
}

export const ELIGIBLE_SET_CAP = 5;

export interface EligibleModelsResult {
  models: EligibleModel[];
  excluded: Exclusion[];
  /** Set only for role "planner": the pinned model, returned unchanged. */
  pinned?: string;
}

type Outcome = EligibleModel | { reason: ExclusionReason };

function requireNonNegativeFinite(value: unknown, field: string): void {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new Error(`invalid_eligible_input:${field}`);
  }
}

/** Schedule from the candidate's own schedule, else one tier from per-token prices; undefined if neither is usable. */
function scheduleFor(candidate: EligibleCandidate, now: number): PriceSchedule | undefined {
  if (candidate.priceSchedule) {
    try {
      return validatePriceSchedule(candidate.priceSchedule);
    } catch {
      // An invalid schedule falls through to the per-token prices.
    }
  }
  const prompt = candidate.promptPriceUsdPerToken;
  const completion = candidate.completionPriceUsdPerToken;
  if (typeof prompt !== "number" || typeof completion !== "number") return undefined;
  if (!Number.isFinite(prompt) || !Number.isFinite(completion) || prompt < 0 || completion < 0) return undefined;
  try {
    return singleTierSchedule(
      candidate.model,
      prompt,
      completion,
      "catalog",
      candidate.catalogObservedAt ?? new Date(now).toISOString(),
    );
  } catch {
    return undefined;
  }
}

function evaluateCandidate(input: EligibleModelsInput, candidate: EligibleCandidate): Outcome {
  const { need } = input;

  // 1. Payer. A candidate without a payer is the Space's own BYOK route (see the field's doc).
  const payer = candidate.payer ?? "byok";
  if (payer !== input.payer) return { reason: "payer_mismatch" };
  if (input.payer === "byok" && candidate.model !== input.pinnedModel) return { reason: "payer_mismatch" };

  // 2. Worker pool: the free catalog, and the plan's own access check as defence in depth.
  const prompt = candidate.promptPriceUsdPerToken;
  const completion = candidate.completionPriceUsdPerToken;
  const price = typeof prompt === "number" && typeof completion === "number"
    ? { inUsdPer1M: prompt * 1e6, outUsdPer1M: completion * 1e6 }
    : null;
  if (!isInPlanCatalog("free", candidate.model) || !evaluatePlanModelAccess(input.plan, candidate.model, price).allowed) {
    return { reason: "not_in_worker_pool" };
  }

  // 3. Fresh, tool-capable evidence.
  if (!isOpenRouterPlannerCandidate(candidate, input.now)) return { reason: "evidence_stale" };

  // 4-5. Modalities and request parameters.
  const inputModalities = candidate.inputModalities ?? [];
  if (need.modalities.some((modality) => !inputModalities.includes(modality))) return { reason: "missing_modality" };
  const parameters = candidate.supportedParameters ?? [];
  if (need.parameters.some((parameter) => !parameters.includes(parameter))) return { reason: "missing_parameter" };

  // 6. Window.
  const contextLength = candidate.contextLength ?? 0;
  if (contextLength < need.contextTokens) return { reason: "window_too_small" };

  // 7. Complete price schedule.
  const schedule = scheduleFor(candidate, input.now);
  if (!schedule) return { reason: "price_unknown" };

  // 8. Worst case of the next request must fit the inherited budget.
  const worstCaseMicroUsd = worstCaseRequestMicroUsd(schedule, need.contextTokens, need.maxOutputTokens);
  if (worstCaseMicroUsd > input.inheritedBudgetMicroUsd) return { reason: "over_inherited_budget" };

  // 9. Price ceiling at the tier this request would use (last tier with fromInputTokens <= contextTokens).
  if (input.priceCeiling) {
    let tier = schedule.tiers[0];
    for (const candidateTier of schedule.tiers) if (candidateTier.fromInputTokens <= need.contextTokens) tier = candidateTier;
    if (tier && (tier.inUsdPer1M / 1e6 > input.priceCeiling.inUsdPerToken || tier.outUsdPer1M / 1e6 > input.priceCeiling.outUsdPerToken)) {
      return { reason: "over_price_ceiling" };
    }
  }

  return { model: candidate.model, schedule, windowTokens: contextLength, worstCaseMicroUsd };
}

export function eligibleModels(input: EligibleModelsInput): EligibleModelsResult {
  // R6: the planner is never rerouted. Its pinned model passes through unchanged; no checks run.
  if (input.role === "planner") return { models: [], excluded: [], pinned: input.pinnedModel };

  requireNonNegativeFinite(input.need.contextTokens, "contextTokens");
  requireNonNegativeFinite(input.need.maxOutputTokens, "maxOutputTokens");
  requireNonNegativeFinite(input.inheritedBudgetMicroUsd, "inheritedBudgetMicroUsd");

  const seen = new Set<string>();
  const models: EligibleModel[] = [];
  const excluded: Exclusion[] = [];
  for (const candidate of input.candidates) {
    if (seen.has(candidate.model)) continue;
    seen.add(candidate.model);
    const outcome = evaluateCandidate(input, candidate);
    if ("reason" in outcome) excluded.push({ model: candidate.model, reason: outcome.reason });
    else models.push(outcome);
  }

  models.sort((a, b) => a.worstCaseMicroUsd - b.worstCaseMicroUsd || (a.model < b.model ? -1 : a.model > b.model ? 1 : 0));
  // Models dropped by the cap are not check failures, so they are not reported as excluded.
  return { models: models.slice(0, ELIGIBLE_SET_CAP), excluded };
}
