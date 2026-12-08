import type { D1Database } from "@cloudflare/workers-types";

export interface OpenRouterReconciliationUsage {
  id: string;
  provider: string | null;
  payerKind: string | null;
  providerCostMicros: number | null;
  generationId?: string | null;
  generationIds?: string[];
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

export interface OpenRouterReconciliationJobDependencies {
  loadUsage(start: string, end: string): Promise<OpenRouterReconciliationUsage[]>;
  /** Supplies an authenticated account total; null means the endpoint is unavailable. */
  loadActivityCostMicros(start: string, end: string): Promise<number | null>;
  /** Verify only the deterministic sample selected by the reconciliation core. */
  verifyGenerationIds(ids: string[]): Promise<ReadonlySet<string>>;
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
  const missingGenerations = [...new Set(sampled.flatMap((row) => {
    const ids = row.generationIds ?? (row.generationId ? [row.generationId] : []);
    return ids.length ? ids.filter((id) => !input.verifiedGenerationIds.has(id)) : [`usage:${row.id}`];
  }))].sort();
  const mismatchMicros = input.activityCostMicros === null ? null : Math.abs(providerCostMicros - input.activityCostMicros);
  const mismatchRate = mismatchMicros === null ? null : mismatchMicros / Math.max(providerCostMicros, input.activityCostMicros as number, 1);
  return { usageCount: rows.length, providerCostMicros, activityCostMicros: input.activityCostMicros,
    mismatchMicros, mismatchRate, missingGenerations,
    alert: missingGenerations.length > 0 || (mismatchRate !== null && mismatchRate > threshold) };
}

/** Fixture-friendly orchestration boundary. Provider endpoint/authentication stays injected and unconfigured. */
export async function runOpenRouterReconciliationJob(input: {
  day: string;
  dependencies: OpenRouterReconciliationJobDependencies;
  samplePercent?: number;
  alertThreshold?: number;
}): Promise<OpenRouterReconciliationReport> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.day)) throw new RangeError("openrouter_reconciliation_day_invalid");
  const dayStart = new Date(`${input.day}T00:00:00.000Z`);
  if (!Number.isFinite(dayStart.getTime()) || dayStart.toISOString().slice(0, 10) !== input.day)
    throw new RangeError("openrouter_reconciliation_day_invalid");
  const start = dayStart.toISOString();
  const end = new Date(dayStart.getTime() + 86_400_000).toISOString();
  const samplePercent = input.samplePercent ?? 1;
  if (!Number.isFinite(samplePercent) || samplePercent < 0 || samplePercent > 100)
    throw new RangeError("openrouter_reconciliation_threshold_invalid");
  const [usage, activityCostMicros] = await Promise.all([
    input.dependencies.loadUsage(start, end),
    input.dependencies.loadActivityCostMicros(start, end),
  ]);
  const sample = usage.filter((row) => row.provider?.toLowerCase() === "openrouter" && row.payerKind === "platform"
    && row.providerCostMicros !== null && sampleHash(row.id) % 10_000 < samplePercent * 100);
  const generationIds = [...new Set(sample.flatMap((row) => row.generationIds ?? (row.generationId ? [row.generationId] : [])))].sort();
  const verifiedGenerationIds = await input.dependencies.verifyGenerationIds(generationIds);
  return reconcileOpenRouterDay({ usage, activityCostMicros, verifiedGenerationIds, samplePercent,
    ...(input.alertThreshold !== undefined ? { alertThreshold: input.alertThreshold } : {}) });
}

/** Load the platform-paid OpenRouter rows and their persisted generation IDs for a UTC day. */
export async function loadOpenRouterDayUsage(db: D1Database, start: string, end: string): Promise<OpenRouterReconciliationUsage[]> {
  const startMs = Date.parse(start), endMs = Date.parse(end);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) throw new RangeError("openrouter_reconciliation_window_invalid");
  const result = await db.prepare(`SELECT u.id,u.provider,u.payer_kind,u.provider_cost_micros,g.generation_id
    FROM usage_events u LEFT JOIN openrouter_generation_receipts g ON g.usage_event_id=u.id
    WHERE u.provider='openrouter' AND u.payer_kind='platform' AND u.provider_cost_micros IS NOT NULL
      AND u.recorded_at>=? AND u.recorded_at<? ORDER BY u.id,g.generation_id`)
    .bind(start, end).all<{ id: string; provider: string; payer_kind: string; provider_cost_micros: number; generation_id: string | null }>();
  const rows = new Map<string, OpenRouterReconciliationUsage>();
  for (const row of result.results ?? []) {
    const current = rows.get(row.id);
    if (current) { if (row.generation_id) current.generationIds!.push(row.generation_id); continue; }
    rows.set(row.id, { id: row.id, provider: row.provider, payerKind: row.payer_kind,
      providerCostMicros: row.provider_cost_micros, generationIds: row.generation_id ? [row.generation_id] : [] });
  }
  return [...rows.values()];
}
