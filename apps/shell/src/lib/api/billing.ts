// 11.G1 / 11.G9: typed clients for the billing read endpoints the router proxies to the billing worker.
// Shapes follow workers/billing/src/index.ts, usage-alerts.ts and model-cost-preview.ts.
import { apiFetch } from "./core";
import type { SessionCredentials } from "./core";

export const USAGE_ALERT_THRESHOLDS = [50, 80, 100] as const;
export type UsageAlertThreshold = (typeof USAGE_ALERT_THRESHOLDS)[number];

export interface BillingPlan {
  tier: string;
  monthly_price_usd: number;
  monthly_credits: number;
  max_parallel_workers: number;
  byok_only: boolean;
}

export interface BillingPlansResponse {
  plans: BillingPlan[];
}

export interface UsageAlert {
  threshold: number;
  percent: number;
  level: "warning" | "exceeded";
}

export type UsageAlertMetric = "spaces" | "kb_docs" | "api_calls";

export interface UsageAlertsResponse {
  plan_tier: string;
  thresholds: number[];
  metrics: Record<UsageAlertMetric, { current: number; limit: number; alerts: UsageAlert[] }>;
}

export interface ModelCatalogEntry {
  model_id: string;
  is_default: boolean;
  input_usd_per_1k_tokens: number;
  output_usd_per_1k_tokens: number;
  estimated_cost_per_typical_task_usd: number;
}

export interface ModelCatalogResponse {
  typical_task_tokens: { input: number; output: number };
  models: ModelCatalogEntry[];
}

/** Thresholds are sent as a comma list; the worker accepts a non-empty subset of 50, 80 and 100 only. */
export function usageAlertThresholdQuery(thresholds: readonly number[]): string {
  const valid = [...new Set(thresholds)].filter((t): t is UsageAlertThreshold => (USAGE_ALERT_THRESHOLDS as readonly number[]).includes(t)).sort((a, b) => a - b);
  if (valid.length === 0) throw new Error("usage alert thresholds must be a non-empty subset of 50, 80, 100");
  return valid.join(",");
}

export function getBillingPlans(session?: SessionCredentials): Promise<BillingPlansResponse> {
  return apiFetch<BillingPlansResponse>("/v1/billing/plans", session ? { session, cache: "no-store" } : { cache: "no-store" });
}

export function getBillingUsageAlerts(
  session: SessionCredentials,
  thresholds: readonly number[] = USAGE_ALERT_THRESHOLDS,
): Promise<UsageAlertsResponse> {
  return apiFetch<UsageAlertsResponse>(`/v1/billing/usage-alerts?thresholds=${encodeURIComponent(usageAlertThresholdQuery(thresholds))}`, { session, cache: "no-store" });
}

export function getBillingModelCatalog(session?: SessionCredentials): Promise<ModelCatalogResponse> {
  return apiFetch<ModelCatalogResponse>("/v1/billing/model-catalog", session ? { session, cache: "no-store" } : { cache: "no-store" });
}
