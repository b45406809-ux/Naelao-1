import { describe, expect, it } from "vitest";
import { reconcileOpenRouterDay } from "./openrouter-reconciliation.js";

describe("OpenRouter daily reconciliation", () => {
  it("alerts with each sampled generation missing from verified receipts", () => {
    const report = reconcileOpenRouterDay({
      usage: [
        { id: "usage-a", provider: "openrouter", payerKind: "platform", providerCostMicros: 100, generationId: "gen-a" },
        { id: "usage-b", provider: "openrouter", payerKind: "platform", providerCostMicros: 200, generationId: "gen-b" },
        { id: "usage-c", provider: "openrouter", payerKind: "platform", providerCostMicros: 300, generationId: "gen-c" },
        { id: "usage-d", provider: "openrouter", payerKind: "platform", providerCostMicros: 400, generationId: "gen-d" },
        { id: "byok", provider: "openrouter", payerKind: "byok", providerCostMicros: 999, generationId: "gen-byok" },
      ],
      activityCostMicros: 1_000,
      verifiedGenerationIds: new Set(["gen-a"]),
      samplePercent: 100,
    });
    expect(report).toEqual({ usageCount: 4, providerCostMicros: 1_000, activityCostMicros: 1_000, mismatchMicros: 0,
      mismatchRate: 0, missingGenerations: ["gen-b", "gen-c", "gen-d"], alert: true });
  });

  it("flags account activity variance above 0.5 percent and rejects invalid inputs", () => {
    const base = { usage: [{ id: "usage-a", provider: "openrouter", payerKind: "platform", providerCostMicros: 100_000,
      generationId: "gen-a" }], verifiedGenerationIds: new Set(["gen-a"]), samplePercent: 100 };
    expect(reconcileOpenRouterDay({ ...base, activityCostMicros: 99_000 }).alert).toBe(true);
    expect(reconcileOpenRouterDay({ ...base, activityCostMicros: 99_900 }).alert).toBe(false);
    expect(() => reconcileOpenRouterDay({ ...base, activityCostMicros: -1 })).toThrow(RangeError);
  });
});
