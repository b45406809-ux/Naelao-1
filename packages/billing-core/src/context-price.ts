/**
 * Input-context-tiered price schedules and per-request cost math (pure, no I/O).
 *
 * A tier is selected by the request's TOTAL input tokens, and that tier's prices apply to all of
 * that request's input tokens. All money results are integer micro-USD, rounded up.
 */
import { usdToMicro } from "./audit-spend-gate.js";

export interface PriceTier {
  fromInputTokens: number; // inclusive; first tier is 0
  inUsdPer1M: number;
  outUsdPer1M: number;
  cacheReadUsdPer1M?: number; // absent = cached tokens billed at the full input price
}
export interface PriceSchedule {
  model: string;
  tiers: PriceTier[];
  source: "catalog" | "snapshot" | "fixture";
  observedAt: string;
}
export interface RequestUsage {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
}

const MAX_TIERS = 4;

const invalid = (why: string): Error => new Error(`invalid_price_schedule:${why}`);

/** Returns the schedule if valid; otherwise throws `invalid_price_schedule:<why>`. */
export function validatePriceSchedule(s: PriceSchedule): PriceSchedule {
  const { tiers } = s;
  if (tiers.length < 1 || tiers.length > MAX_TIERS) throw invalid("tiers_must_be_1_to_4");
  const finiteNonNeg = (n: number | undefined) => n === undefined || (Number.isFinite(n) && n >= 0);
  tiers.forEach((t, i) => {
    if (!Number.isFinite(t.fromInputTokens) || t.fromInputTokens < 0) throw invalid("non_finite_or_negative_threshold");
    if (i === 0 && t.fromInputTokens !== 0) throw invalid("first_tier_not_zero");
    if (i > 0 && t.fromInputTokens <= (tiers[i - 1]?.fromInputTokens ?? -1)) throw invalid("tiers_unsorted");
    if (!Number.isFinite(t.inUsdPer1M) || !Number.isFinite(t.outUsdPer1M)) throw invalid("non_finite_value");
    if (!finiteNonNeg(t.cacheReadUsdPer1M)) throw invalid("non_finite_value");
    if (t.inUsdPer1M < 0 || t.outUsdPer1M < 0 || (t.cacheReadUsdPer1M ?? 0) < 0) throw invalid("negative_price");
  });
  return s;
}

/** Builds a one-tier schedule from per-TOKEN USD prices (converted to per-1M). */
export function singleTierSchedule(
  model: string,
  inUsdPerToken: number,
  outUsdPerToken: number,
  source: PriceSchedule["source"],
  observedAt: string,
): PriceSchedule {
  return validatePriceSchedule({
    model,
    tiers: [{ fromInputTokens: 0, inUsdPer1M: inUsdPerToken * 1e6, outUsdPer1M: outUsdPerToken * 1e6 }],
    source,
    observedAt,
  });
}

function validateUsage(u: RequestUsage): void {
  const ok = (n: number) => Number.isFinite(n) && n >= 0;
  if (!ok(u.inputTokens) || !ok(u.cachedInputTokens) || !ok(u.outputTokens)) throw invalid("invalid_usage");
  if (u.cachedInputTokens > u.inputTokens) throw invalid("cached_exceeds_input");
}

/** Price tier for a request: the last tier whose threshold is <= the request's total input tokens. */
function tierFor(s: PriceSchedule, inputTokens: number): PriceTier {
  let tier = s.tiers[0];
  for (const t of s.tiers) if (t.fromInputTokens <= inputTokens) tier = t;
  if (!tier) throw invalid("tiers_must_be_1_to_4");
  return tier;
}

/** Request cost in micro-USD, rounded up. */
export function requestCostMicroUsd(schedule: PriceSchedule, usage: RequestUsage): number {
  validatePriceSchedule(schedule);
  validateUsage(usage);
  const tier = tierFor(schedule, usage.inputTokens);
  const uncached = usage.inputTokens - usage.cachedInputTokens;
  const cacheRate = tier.cacheReadUsdPer1M ?? tier.inUsdPer1M;
  const costUsd =
    (uncached * tier.inUsdPer1M + usage.cachedInputTokens * cacheRate + usage.outputTokens * tier.outUsdPer1M) / 1e6;
  // Math.max normalizes the -0 that Math.ceil(-1e-9) yields for a zero-cost request.
  return Math.max(0, usdToMicro(costUsd));
}

/** Worst case for a request with no cache hits and the full output budget used. */
export function worstCaseRequestMicroUsd(schedule: PriceSchedule, inputTokens: number, maxOutputTokens: number): number {
  return requestCostMicroUsd(schedule, { inputTokens, cachedInputTokens: 0, outputTokens: maxOutputTokens });
}

/** Threshold of the first tier above `inputTokens`, or null when no tier boundary remains. */
export function nextCliff(schedule: PriceSchedule, inputTokens: number): number | null {
  validatePriceSchedule(schedule);
  for (const t of schedule.tiers) if (t.fromInputTokens > inputTokens) return t.fromInputTokens;
  return null;
}
