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

export interface OpenRouterReconciliationReceiptResult { inserted: boolean; replayed: boolean }
export interface OpenRouterReconciliationAlertPayload {
  reportId: string;
  reportDay: string;
  usageCount: number;
  providerCostMicros: number;
  activityCostMicros: number | null;
  mismatchRate: number | null;
  missingGenerationCount: number;
  missingGenerations: string[];
  missingGenerationsTruncated: boolean;
  reasons: Array<"missing_generations" | "account_activity_mismatch">;
  createdAt: string;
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

/** Persist the report as bounded append-only evidence; replay IDs must preserve the original result. */
export async function persistOpenRouterReconciliationReport(input: {
  db: D1Database;
  reportId: string;
  reportDay: string;
  report: OpenRouterReconciliationReport;
  createdAt?: string;
}): Promise<OpenRouterReconciliationReceiptResult> {
  if (!input.reportId || input.reportId.length > 160 || !/^\d{4}-\d{2}-\d{2}$/.test(input.reportDay)
    || new Date(`${input.reportDay}T00:00:00.000Z`).toISOString().slice(0, 10) !== input.reportDay)
    throw new RangeError("openrouter_reconciliation_receipt_identity_invalid");
  const { report } = input;
  if (!Number.isSafeInteger(report.usageCount) || report.usageCount < 0 || !Number.isSafeInteger(report.providerCostMicros)
    || report.providerCostMicros < 0 || (report.activityCostMicros !== null && (!Number.isSafeInteger(report.activityCostMicros) || report.activityCostMicros < 0))
    || (report.mismatchMicros !== null && (!Number.isSafeInteger(report.mismatchMicros) || report.mismatchMicros < 0))
    || (report.mismatchRate !== null && (!Number.isFinite(report.mismatchRate) || report.mismatchRate < 0)))
    throw new RangeError("openrouter_reconciliation_report_invalid");
  const missing = [...new Set(report.missingGenerations)].sort();
  if (missing.some((id) => typeof id !== "string" || id.length === 0 || id.length > 256))
    throw new RangeError("openrouter_reconciliation_generation_id_invalid");
  const retainedMissing = missing.slice(0, 100);
  const missingJson = JSON.stringify(retainedMissing);
  const createdAt = input.createdAt ?? new Date().toISOString();
  if (!Number.isFinite(Date.parse(createdAt))) throw new RangeError("openrouter_reconciliation_created_at_invalid");
  const result = await input.db.prepare(`INSERT OR IGNORE INTO openrouter_reconciliation_reports
    (id,report_day,usage_count,provider_cost_micros,activity_cost_micros,mismatch_micros,mismatch_rate,
      missing_generation_count,missing_generations_json,missing_generations_truncated,alert,created_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`)
    .bind(input.reportId,input.reportDay,report.usageCount,report.providerCostMicros,report.activityCostMicros,
      report.mismatchMicros,report.mismatchRate,missing.length,missingJson,missing.length>retainedMissing.length?1:0,
      report.alert?1:0,createdAt).run();
  if ((result.meta?.changes ?? 0) > 0) return { inserted: true, replayed: false };
  const existing = await input.db.prepare(`SELECT report_day,usage_count,provider_cost_micros,activity_cost_micros,mismatch_micros,
    mismatch_rate,missing_generation_count,missing_generations_json,missing_generations_truncated,alert
    FROM openrouter_reconciliation_reports WHERE id=?`).bind(input.reportId)
    .first<{report_day:string;usage_count:number;provider_cost_micros:number;activity_cost_micros:number|null;mismatch_micros:number|null;
      mismatch_rate:number|null;missing_generation_count:number;missing_generations_json:string;missing_generations_truncated:number;alert:number}>();
  if (!existing || existing.report_day!==input.reportDay || existing.usage_count!==report.usageCount
    || existing.provider_cost_micros!==report.providerCostMicros || existing.activity_cost_micros!==report.activityCostMicros
    || existing.mismatch_micros!==report.mismatchMicros || existing.mismatch_rate!==report.mismatchRate
    || existing.missing_generation_count!==missing.length || existing.missing_generations_json!==missingJson
    || existing.missing_generations_truncated!==(missing.length>retainedMissing.length?1:0) || existing.alert!==(report.alert?1:0))
    throw new Error("openrouter_reconciliation_report_replay_conflict");
  return { inserted: false, replayed: true };
}

/** Build bounded, read-only alert payloads from durable reports; delivery belongs to an approved sink. */
export async function loadOpenRouterReconciliationAlerts(input: {
  db: D1Database;
  reportDay?: string;
  limit?: number;
}): Promise<OpenRouterReconciliationAlertPayload[]> {
  if (input.reportDay !== undefined && (!/^\d{4}-\d{2}-\d{2}$/.test(input.reportDay)
    || new Date(`${input.reportDay}T00:00:00.000Z`).toISOString().slice(0, 10) !== input.reportDay))
    throw new RangeError("openrouter_reconciliation_day_invalid");
  const limit = input.limit ?? 100;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new RangeError("openrouter_reconciliation_alert_limit_invalid");
  const statement = input.reportDay === undefined
    ? input.db.prepare(`SELECT id,report_day,usage_count,provider_cost_micros,activity_cost_micros,mismatch_rate,
        missing_generation_count,missing_generations_json,missing_generations_truncated,created_at
      FROM openrouter_reconciliation_reports WHERE alert=1 ORDER BY created_at DESC,id LIMIT ?`).bind(limit)
    : input.db.prepare(`SELECT id,report_day,usage_count,provider_cost_micros,activity_cost_micros,mismatch_rate,
        missing_generation_count,missing_generations_json,missing_generations_truncated,created_at
      FROM openrouter_reconciliation_reports WHERE alert=1 AND report_day=? ORDER BY created_at DESC,id LIMIT ?`).bind(input.reportDay,limit);
  const rows = await statement.all<{id:string;report_day:string;usage_count:number;provider_cost_micros:number;activity_cost_micros:number|null;
    mismatch_rate:number|null;missing_generation_count:number;missing_generations_json:string;missing_generations_truncated:number;created_at:string}>();
  return (rows.results ?? []).map((row) => {
    let missingGenerations: unknown;
    try { missingGenerations = JSON.parse(row.missing_generations_json); }
    catch { throw new Error("openrouter_reconciliation_report_payload_invalid"); }
    if (!Array.isArray(missingGenerations) || missingGenerations.length > 100
      || missingGenerations.some((id) => typeof id !== "string" || id.length > 256))
      throw new Error("openrouter_reconciliation_report_payload_invalid");
    const reasons: OpenRouterReconciliationAlertPayload["reasons"] = [];
    if (row.missing_generation_count > 0) reasons.push("missing_generations");
    if (row.mismatch_rate !== null && row.mismatch_rate > 0.005) reasons.push("account_activity_mismatch");
    return { reportId:row.id,reportDay:row.report_day,usageCount:row.usage_count,providerCostMicros:row.provider_cost_micros,
      activityCostMicros:row.activity_cost_micros,mismatchRate:row.mismatch_rate,missingGenerationCount:row.missing_generation_count,
      missingGenerations,missingGenerationsTruncated:row.missing_generations_truncated===1,
      reasons,createdAt:row.created_at };
  });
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
