import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi, afterEach } from "vitest";
import { BillingPanel, alertText, formatUsd, METRIC_LABELS } from "./BillingPanel";
import { usageAlertThresholdQuery, getBillingUsageAlerts, getBillingPlans, getBillingModelCatalog, type UsageAlertsResponse } from "@/lib/api";

const plans = [
  { tier: "free", monthly_price_usd: 0, monthly_credits: 1000, max_parallel_workers: 1, byok_only: false },
  { tier: "pro", monthly_price_usd: 20, monthly_credits: 50000, max_parallel_workers: 4, byok_only: true },
];

const usage: UsageAlertsResponse = {
  plan_tier: "free",
  thresholds: [50, 80, 100],
  metrics: {
    spaces: { current: 1, limit: 1, alerts: [{ threshold: 50, percent: 100, level: "exceeded" }, { threshold: 80, percent: 100, level: "exceeded" }] },
    kb_docs: { current: 2, limit: 10, alerts: [] },
    api_calls: { current: 0, limit: 0, alerts: [] },
  },
};

const catalog = {
  typical_task_tokens: { input: 4000, output: 1000 },
  models: [{ model_id: "example/model-default", is_default: true, input_usd_per_1k_tokens: 0.0001, output_usd_per_1k_tokens: 0.0004, estimated_cost_per_typical_task_usd: 0.0008 }],
};

describe("BillingPanel (11.G1, 11.G9)", () => {
  it("shows plan prices, credits and the bring-your-own-key marker", () => {
    const html = renderToStaticMarkup(<BillingPanel plans={plans} usage={null} catalog={null} error={null} />);
    expect(html).toContain('aria-label="Plan prices"');
    expect(html).toContain("Free");
    expect(html).toContain("$20 / month");
    expect(html).toContain("50,000");
    expect(html).toContain("pro (bring your own key)");
  });

  it("lists each usage metric with its alerts, and says so when none apply", () => {
    const html = renderToStaticMarkup(<BillingPanel plans={null} usage={usage} catalog={null} error={null} />);
    expect(html).toContain("Spaces</strong>: 1 of 1");
    expect(html).toContain("Limit reached (100% used)");
    expect(html).toContain("Knowledge documents</strong>: 2 of 10 · no alerts");
  });

  it("shows the model catalogue with the default marked and the typical task estimate", () => {
    const html = renderToStaticMarkup(<BillingPanel plans={null} usage={null} catalog={catalog} error={null} />);
    expect(html).toContain("example/model-default (default)");
    expect(html).toContain("$0.0008");
    expect(html).toContain("4,000 input and 1,000 output tokens");
  });

  it("keeps loading states per section and shows a single error", () => {
    const html = renderToStaticMarkup(<BillingPanel plans={null} usage={null} catalog={null} error="Plans are unavailable right now." />);
    expect(html).toContain('role="alert"');
    expect(html).not.toContain("Loading plans");
  });

  it("formats money and alert text", () => {
    expect(formatUsd(20, 0)).toBe("$20");
    expect(alertText({ threshold: 80, percent: 83, level: "warning" })).toBe("80% alert: 83% used");
    expect(METRIC_LABELS.api_calls).toBe("API calls");
  });
});

describe("billing API client (11.G1)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("builds a sorted, de-duplicated threshold query and rejects unknown thresholds", () => {
    expect(usageAlertThresholdQuery([80, 50, 80])).toBe("50,80");
    expect(() => usageAlertThresholdQuery([42])).toThrow();
    expect(() => usageAlertThresholdQuery([])).toThrow();
  });

  it("calls the three billing routes with the expected paths and returns the body", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      calls.push(url);
      const body = url.includes("usage-alerts") ? usage : url.includes("model-catalog") ? catalog : { plans };
      return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    }));
    const session = { sessionToken: "nps_test", endUserId: "euid_test" };

    expect((await getBillingPlans(session)).plans).toHaveLength(2);
    expect((await getBillingUsageAlerts(session, [50, 80])).plan_tier).toBe("free");
    expect((await getBillingModelCatalog()).models[0]?.is_default).toBe(true);

    expect(calls.some((u) => u.endsWith("/billing/plans"))).toBe(true);
    expect(calls.some((u) => u.endsWith("/billing/usage-alerts?thresholds=50%2C80"))).toBe(true);
    expect(calls.some((u) => u.endsWith("/billing/model-catalog"))).toBe(true);
  });
});
