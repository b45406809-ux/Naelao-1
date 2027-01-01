// 11.G1 / 11.G9: typed clients for the billing read endpoints the router proxies to the billing worker.
// Shapes follow workers/billing/src/index.ts, usage-alerts.ts and model-cost-preview.ts.
import { ApiError } from "../request";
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
  /** False until a payment provider is set up; no checkout can open before that. */
  payments_enabled?: boolean;
  /** Credit packs on sale here (one-time). */
  topups?: Array<{ credits: number; usd: number }>;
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

/** The team account's plan. */
export const getBillingSubscription = (session: SessionCredentials) => apiFetch<{ plan_tier: string }>("/v1/billing/subscription", { session, cache: "no-store" });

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

export type PaidTier = "growth" | "business";
export interface Invoice { provider: string; plan_tier: string; amount_cents: number; currency: string; paid_at: string }
export interface InvoiceList { data: Invoice[]; has_more: boolean }
/** The part of a product user's billing status that lists what they paid. */
export interface PurchaseHistory { purchase_history?: { purchases: Array<{ provider: string; plan_tier: string; amount_cents: number; currency: string; purchased_at: string }>; has_more: boolean } }

const OFF = new Set(["checkout_provider_unavailable", "customer_billing_unavailable", "billing_unavailable"]);
/** The page to send the person to, or null when payments are not switched on. */
async function paymentPage(request: Promise<{ checkout_url?: string; portal_url?: string }>): Promise<string | null> {
  let result: { checkout_url?: string; portal_url?: string };
  try {
    result = await request;
  } catch (cause) {
    if (cause instanceof ApiError && cause.errorCode && OFF.has(cause.errorCode)) return null;
    throw cause;
  }
  const url = result.checkout_url ?? result.portal_url ?? "";
  if (!url.startsWith("https://")) throw new Error("The payment page did not open. Try again.");
  return url;
}
const post = (session: SessionCredentials, body?: unknown) => ({ method: "POST" as const, session, ...(body ? { body: JSON.stringify(body) } : {}) });

export const startPlanCheckout = (session: SessionCredentials, plan: PaidTier, returnTo: string) => paymentPage(apiFetch("/v1/billing/checkout", post(session, { plan, success_url: returnTo })));
export const startTopupCheckout = (session: SessionCredentials, credits: number, returnTo: string) => paymentPage(apiFetch("/v1/billing/topup", post(session, { credits, success_url: returnTo })));
export const openBillingPortal = (session: SessionCredentials) => paymentPage(apiFetch("/v1/billing/portal", post(session)));
export const startCustomerCheckout = (spaceId: string, session: SessionCredentials, plan: PaidTier, returnTo: string) => paymentPage(apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/customer-checkout`, post(session, { plan, success_url: returnTo })));
export const openCustomerPortal = (spaceId: string, session: SessionCredentials) => paymentPage(apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/customer-portal`, post(session)));
export const getBillingInvoices = (session: SessionCredentials) => apiFetch<InvoiceList>("/v1/billing/invoices", { session, cache: "no-store" });

// D10.M11.6: included usage and extra usage.
export interface UsageWindows { available: boolean; unlimited?: boolean; credits_cover?: boolean; windows?: Array<{ kind: "5h" | "week"; used_percent: number; resets_at: string }> }
export interface ExtraUsage { available: boolean; enabled?: boolean; monthly_limit_usd?: number | null; spent_this_month_usd?: number; balance_credits?: number; topups?: Array<{ credits: number; usd: number }> }

export const getUsageWindows = (spaceId: string, session: SessionCredentials) =>
  apiFetch<UsageWindows>(`/v1/spaces/${encodeURIComponent(spaceId)}/usage-windows`, { session, cache: "no-store" });
export const getExtraUsage = (session: SessionCredentials) => apiFetch<ExtraUsage>("/v1/billing/extra-usage", { session, cache: "no-store" });
export const setExtraUsage = (session: SessionCredentials, enabled: boolean, monthlyLimitUsd?: number) =>
  apiFetch<{ enabled: boolean }>("/v1/billing/extra-usage", { session, method: "PUT", body: JSON.stringify({ enabled, ...(monthlyLimitUsd === undefined ? {} : { monthly_limit_usd: monthlyLimitUsd }) }) });
/** A signed-up person's own extra usage, kept apart from the organisation's. `spaceId` is the product's root. */
export const getCustomerExtraUsage = (spaceId: string, session: SessionCredentials) => apiFetch<ExtraUsage>(`/v1/spaces/${encodeURIComponent(spaceId)}/customer-extra-usage`, { session, cache: "no-store" });
export const setCustomerExtraUsage = (spaceId: string, session: SessionCredentials, enabled: boolean, monthlyLimitUsd?: number) =>
  apiFetch<{ enabled: boolean }>(`/v1/spaces/${encodeURIComponent(spaceId)}/customer-extra-usage`, { session, method: "PUT", body: JSON.stringify({ enabled, ...(monthlyLimitUsd === undefined ? {} : { monthly_limit_usd: monthlyLimitUsd }) }) });
export const startCustomerTopup = (spaceId: string, session: SessionCredentials, credits: number, returnTo: string) => paymentPage(apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/customer-extra-usage`, post(session, { credits, success_url: returnTo })));
