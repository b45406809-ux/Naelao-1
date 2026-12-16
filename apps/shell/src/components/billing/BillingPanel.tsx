import * as React from "react";
import type { BillingPlan, ModelCatalogResponse, UsageAlertMetric, UsageAlertsResponse } from "@/lib/api";

// 11.G1 / 11.G9: the Billing page body. Read-only: plan prices and credits, usage alerts at 50/80/100% and the
// model catalogue with per-task cost estimates. Checkout and plan changes stay on the Plan page.
export const METRIC_LABELS: Record<UsageAlertMetric, string> = {
  spaces: "Spaces",
  kb_docs: "Knowledge documents",
  api_calls: "API calls",
};

export function formatUsd(value: number, fractionDigits = 2): string {
  return `$${value.toFixed(fractionDigits)}`;
}

export function alertText(alert: { threshold: number; percent: number; level: "warning" | "exceeded" }): string {
  return alert.level === "exceeded"
    ? `Limit reached (${alert.percent}% used)`
    : `${alert.threshold}% alert: ${alert.percent}% used`;
}

export function BillingPanel({ plans, usage, catalog, error }: {
  plans: BillingPlan[] | null;
  usage: UsageAlertsResponse | null;
  catalog: ModelCatalogResponse | null;
  error: string | null;
}) {
  return (
    <div className="billing-panel">
      <h2>Plans</h2>
      {plans === null && !error && <p role="status">Loading plans…</p>}
      {plans && plans.length > 0 && (
        <table aria-label="Plan prices">
          <thead>
            <tr><th scope="col">Plan</th><th scope="col">Monthly price</th><th scope="col">Monthly credits</th><th scope="col">Parallel bots</th></tr>
          </thead>
          <tbody>
            {plans.map((plan) => (
              <tr key={plan.tier}>
                <td>{plan.tier}{plan.byok_only ? " (bring your own key)" : ""}</td>
                <td>{plan.monthly_price_usd === 0 ? "Free" : `${formatUsd(plan.monthly_price_usd, 0)} / month`}</td>
                <td>{plan.monthly_credits.toLocaleString("en-US")}</td>
                <td>{plan.max_parallel_workers}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <h2>Usage alerts</h2>
      {usage === null && !error && <p role="status">Loading usage…</p>}
      {usage && (
        <ul aria-label="Usage alerts">
          {(Object.keys(usage.metrics) as UsageAlertMetric[]).map((metric) => {
            const row = usage.metrics[metric];
            return (
              <li key={metric}>
                <strong>{METRIC_LABELS[metric]}</strong>: {row.current.toLocaleString("en-US")} of {row.limit.toLocaleString("en-US")}
                {row.alerts.length === 0 ? " · no alerts" : row.alerts.map((alert) => <span key={alert.threshold}> · {alertText(alert)}</span>)}
              </li>
            );
          })}
        </ul>
      )}

      <h2>Models</h2>
      {catalog === null && !error && <p role="status">Loading models…</p>}
      {catalog && (
        <table aria-label="Model catalogue">
          <caption>Estimate for a typical task of {catalog.typical_task_tokens.input.toLocaleString("en-US")} input and {catalog.typical_task_tokens.output.toLocaleString("en-US")} output tokens</caption>
          <thead>
            <tr><th scope="col">Model</th><th scope="col">Input per 1k tokens</th><th scope="col">Output per 1k tokens</th><th scope="col">Typical task</th></tr>
          </thead>
          <tbody>
            {catalog.models.map((model) => (
              <tr key={model.model_id}>
                <td>{model.model_id}{model.is_default ? " (default)" : ""}</td>
                <td>{formatUsd(model.input_usd_per_1k_tokens, 4)}</td>
                <td>{formatUsd(model.output_usd_per_1k_tokens, 4)}</td>
                <td>{formatUsd(model.estimated_cost_per_typical_task_usd, 4)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {error && <p role="alert">{error}</p>}
    </div>
  );
}
