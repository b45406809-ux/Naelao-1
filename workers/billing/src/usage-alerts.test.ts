// P11 G1: usage alert thresholds (50/80/100%) — pure evaluation and threshold validation.
import { describe, expect, it } from "vitest";
import { DEFAULT_USAGE_ALERT_THRESHOLDS, evaluateUsageAlerts, normalizeUsageAlertThresholds } from "./usage-alerts.js";

describe("usage alerts (P11 G1)", () => {
  it("defaults to the 80% and 100% alerts", () => {
    expect(DEFAULT_USAGE_ALERT_THRESHOLDS).toEqual([80, 100]);
  });

  it("reports only the thresholds reached, highest first", () => {
    const alerts = evaluateUsageAlerts({ current: 85, limit: 100, thresholds: [50, 80, 100] });
    expect(alerts.map(a => a.threshold)).toEqual([80, 50]);
    expect(alerts[0]).toMatchObject({ threshold: 80, percent: 85, level: "warning" });
  });

  it("marks the 100% alert as exceeded when usage reaches the limit", () => {
    const alerts = evaluateUsageAlerts({ current: 100, limit: 100, thresholds: [80, 100] });
    expect(alerts.map(a => [a.threshold, a.level])).toEqual([[100, "exceeded"], [80, "warning"]]);
  });

  it("returns nothing below every threshold and when usage is unknown", () => {
    expect(evaluateUsageAlerts({ current: 79, limit: 100, thresholds: [80, 100] })).toEqual([]);
    expect(evaluateUsageAlerts({ current: 10, limit: 0, thresholds: [80, 100] })).toEqual([]);
    expect(evaluateUsageAlerts({ current: Number.NaN, limit: 100, thresholds: [80, 100] })).toEqual([]);
  });

  it("accepts only 50, 80 and 100 as thresholds, sorted and unique", () => {
    expect(normalizeUsageAlertThresholds(undefined)).toEqual([80, 100]);
    expect(normalizeUsageAlertThresholds([100, 50, 50])).toEqual([50, 100]);
    expect(normalizeUsageAlertThresholds([90])).toBeNull();
    expect(normalizeUsageAlertThresholds([])).toBeNull();
    expect(normalizeUsageAlertThresholds("80")).toBeNull();
  });
});
