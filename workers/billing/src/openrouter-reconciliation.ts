export interface OpenRouterReconciliationUsage {
  id: string;
  provider: string | null;
  payerKind: string | null;
  providerCostMicros: number | null;
  generationId: string | null;
}

export interface OpenRouterReconciliationReport {
  usageCount: number;
  providerCostMicros: number;
  activityCostMicros: number | null;
  mismatchMicros: number | null;
  mismatchRate: number | null;
  missingGenerations: string[];
  alert: boolean;
}

function sampleHash(value: string): number {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index++) hash = Math.imul(hash ^ value.charCodeAt(index), 16777619) >>> 0;
  return hash;
}

/** Deterministically compare one UTC-day fixture; live OpenRouter account totals remain unverified. */
export function reconcileOpenRouterDay(input: {
  usage: OpenRouterReconciliationUsage[];
  activityCostMicros: number | null;
  verifiedGenerationIds: ReadonlySet<string>;
  samplePercent?: number;
  alertThreshold?: number;
}): OpenRouterReconciliationReport {
  const samplePercent = input.samplePercent ?? 1;
  const threshold = input.alertThreshold ?? 0.005;
  if (!Number.isFinite(samplePercent) || samplePercent < 0 || samplePercent > 100 || !Number.isFinite(threshold) || threshold < 0)
    throw new RangeError("openrouter_reconciliation_threshold_invalid");
  if (input.activityCostMicros !== null && (!Number.isSafeInteger(input.activityCostMicros) || input.activityCostMicros < 0))
    throw new RangeError("openrouter_activity_cost_invalid");
  const rows = input.usage.filter((row) => row.provider?.toLowerCase() === "openrouter" && row.payerKind === "platform"
    && row.providerCostMicros !== null);
  for (const row of rows) if (!Number.isSafeInteger(row.providerCostMicros) || (row.providerCostMicros as number) < 0)
    throw new RangeError("openrouter_provider_cost_invalid");
  const providerCostMicros = rows.reduce((sum, row) => sum + (row.providerCostMicros as number), 0);
  if (!Number.isSafeInteger(providerCostMicros)) throw new RangeError("openrouter_provider_cost_sum_invalid");
  const sampled = rows.filter((row) => sampleHash(row.id) % 10_000 < samplePercent * 100);
  const missingGenerations = [...new Set(sampled.filter((row) => !row.generationId || !input.verifiedGenerationIds.has(row.generationId))
    .map((row) => row.generationId ?? `usage:${row.id}`))].sort();
  const mismatchMicros = input.activityCostMicros === null ? null : Math.abs(providerCostMicros - input.activityCostMicros);
  const mismatchRate = mismatchMicros === null ? null : mismatchMicros / Math.max(providerCostMicros, input.activityCostMicros as number, 1);
  return { usageCount: rows.length, providerCostMicros, activityCostMicros: input.activityCostMicros,
    mismatchMicros, mismatchRate, missingGenerations,
    alert: missingGenerations.length > 0 || (mismatchRate !== null && mismatchRate > threshold) };
}
