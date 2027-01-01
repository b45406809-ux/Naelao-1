// 11.G8: usage the Space paid with its own OpenRouter key is shown as such, never as charged.
import { describe, expect, it } from "vitest";
import { aggregateUsage } from "./usage-summary.js";

const base = { tenant_id: "t", space_id: "s", from: "a", to: "b" };

describe("usage summary marks own-key usage", () => {
  it("counts it as model usage paid by the owner's key, apart from plan usage of the same model", () => {
    const summary = aggregateUsage([
      { event_type: "llm_tokens", model_id: "openrouter/m", payer_kind: "plan_quota", day: "2026-11-01", quantity: 100, cost_credits: 5, events: 1 },
      { event_type: "llm_tokens_byok", model_id: "openrouter/m", payer_kind: "unknown", day: "2026-11-01", quantity: 900, cost_credits: 0, events: 2 },
    ], base);
    expect(summary.byok).toEqual({ tokens: 900, events: 2 });
    expect(summary.by_category.models).toEqual({ cost_credits: 5, events: 3, unpriced_events: 0 });
    expect(summary.by_category.other).toBeUndefined();
    expect(summary.by_payer_kind.byok).toEqual({ cost_credits: 0, events: 2, unpriced_events: 0 });
    expect(summary.by_payer_kind.unknown).toBeUndefined();
    expect(summary.by_model).toEqual([
      { model_id: "openrouter/m", tokens: 100, cost_credits: 5, events: 1, unpriced_events: 0 },
      { model_id: "openrouter/m", tokens: 900, cost_credits: 0, events: 2, unpriced_events: 0, byok: true },
    ]);
  });
});
