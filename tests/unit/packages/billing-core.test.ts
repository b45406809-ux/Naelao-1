import { describe, it, expect } from "vitest";
import {
  computeTokenCostMicro, tokensToCredits, CREDITS_PER_USD, contextWindowForModel, MODEL_CONTEXT_WINDOWS,
  capabilityForModel, isValidReasoningLevel, ALLOWED_MODELS, MODEL_CAPABILITIES,
  UTILITY_MODEL, DEFAULT_WORKING_MODEL, capabilityForModel as capFor,
} from "@naelao/billing-core";

describe("UTILITY_MODEL — cascaded-routing cheap tier (token trick 4)", () => {
  it("is a real, allowed model", () => {
    expect(ALLOWED_MODELS).toContain(UTILITY_MODEL);
  });
  it("has a known context window (not the fallback default)", () => {
    // A model the engine routes utility work to must be in the real capability tables.
    expect(MODEL_CONTEXT_WINDOWS[UTILITY_MODEL]).toBeGreaterThan(0);
    expect(capFor(UTILITY_MODEL)).toBeDefined();
  });
  it("matches the GLM 5.3 Flash default required by D06.M1.1.a", () => {
    expect(UTILITY_MODEL).toBe(DEFAULT_WORKING_MODEL);
  });
});

describe("computeTokenCostMicro — per-model USD pricing", () => {
  it("prices a known model's input/output tokens separately", () => {
    // OpenRouter catalog snapshot: Claude Haiku 5.5 input $0.10/1M, output $0.50/1M.
    const micro = computeTokenCostMicro(1_000_000, 1_000_000, "openrouter/anthropic/claude-haiku-5.5");
    expect(micro).toBe(Math.round((0.1 + 0.5) * 1_000_000));
  });

  it("falls back to a default rate for an unknown model", () => {
    const unknown = computeTokenCostMicro(1000, 1000, "some-future-model");
    expect(unknown).toBe(Math.round(((1000 / 1_000_000) * 3 + (1000 / 1_000_000) * 15) * 1_000_000));
  });
});

describe("tokensToCredits — the ONLY place tokens become the platform credit unit", () => {
  it("converts a real (non-zero) cost to at least 1 credit, never silently free", () => {
    // A single cheap Haiku 5.5 turn — a tiny fraction of a cent in raw USD.
    const credits = tokensToCredits(50, 50, "openrouter/anthropic/claude-haiku-5.5");
    expect(credits).toBeGreaterThanOrEqual(1);
  });

  it("returns 0 credits for zero token usage", () => {
    expect(tokensToCredits(0, 0, "openrouter/anthropic/claude-haiku-5.5")).toBe(0);
  });

  it("charges more for a pricier model given the same token counts", () => {
    const haiku = tokensToCredits(100_000, 100_000, "openrouter/anthropic/claude-haiku-5.5");
    const opus = tokensToCredits(100_000, 100_000, "openrouter/anthropic/claude-opus-5.5");
    expect(opus).toBeGreaterThan(haiku);
  });

  it("is consistent with computeTokenCostMicro under CREDITS_PER_USD", () => {
    const micro = computeTokenCostMicro(500_000, 200_000, "claude-sonnet-4-6");
    const credits = tokensToCredits(500_000, 200_000, "claude-sonnet-4-6");
    expect(credits).toBe(Math.max(1, Math.ceil((micro * 1.15 * CREDITS_PER_USD) / 1_000_000)));
  });
});

describe("contextWindowForModel — §A1.27 per-model context window lookup", () => {
  it("returns a real window size for every known model", () => {
    for (const model of Object.keys(MODEL_CONTEXT_WINDOWS)) {
      expect(contextWindowForModel(model)).toBeGreaterThan(0);
    }
  });

  it("degrades to a sane documented default for an unknown model rather than throwing", () => {
    expect(() => contextWindowForModel("some-future-model")).not.toThrow();
    expect(contextWindowForModel("some-future-model")).toBeGreaterThan(0);
  });
});

// The model switcher's capability-aware config card: which of ALLOWED_MODELS support a
// configurable reasoning-effort/thinking mode, and what levels/wire shape to use.
describe("MODEL_CAPABILITIES / capabilityForModel — reasoning-effort capability registry", () => {
  it("has a registry entry for every allowed model — none silently missing", () => {
    for (const model of ALLOWED_MODELS) {
      expect(MODEL_CAPABILITIES[model]).toBeDefined();
    }
  });

  it("the GLM 5.3 Flash default exposes the documented OpenRouter reasoning levels", () => {
    const cap = capabilityForModel(DEFAULT_WORKING_MODEL);
    expect(cap.reasoningParam).toBe("openrouter_reasoning");
    expect(cap.reasoningLevels).toEqual(["light", "deep"]);
  });

  it("does not invent reasoning controls for a curated model without confirmed support", () => {
    const cap = capabilityForModel("openrouter/anthropic/claude-haiku-5.5");
    expect(cap.reasoningParam).toBe("none");
    expect(cap.reasoningLevels).toEqual([]);
  });

  it("degrades to no-reasoning for an unknown model string rather than throwing", () => {
    expect(() => capabilityForModel("some-future-model")).not.toThrow();
    expect(capabilityForModel("some-future-model").reasoningParam).toBe("none");
  });

  it("isValidReasoningLevel accepts only a level the model actually offers", () => {
    expect(isValidReasoningLevel(DEFAULT_WORKING_MODEL, "deep")).toBe(true);
    expect(isValidReasoningLevel(DEFAULT_WORKING_MODEL, "high")).toBe(false);
    expect(isValidReasoningLevel("openrouter/anthropic/claude-haiku-5.5", "high")).toBe(false);
  });
});
