import { describe, expect, it } from "vitest";
import { inheritPlatformPayerEvidence } from "./openrouter-child-payer.js";

describe("a helper of a run on an unlisted, admitted model", () => {
  const parent = { id: "vendor/unlisted", model: "openrouter/vendor/unlisted", name: "u", contextLength: 100_000, promptPriceUsdPerToken: 0,
    completionPriceUsdPerToken: 0, inputModalities: ["text"], outputModalities: ["text"], supportedParameters: ["tools"],
    catalogObservedAt: new Date().toISOString(), payer: "platform" as const, payerPlan: "growth" };

  it("keeps the parent's admission for the same model, and nothing for another unlisted one", () => {
    expect(inheritPlatformPayerEvidence(parent, parent.model, true)).toBe(parent);
    expect(inheritPlatformPayerEvidence(parent, "openrouter/vendor/other", true)).toBeUndefined();
    expect(inheritPlatformPayerEvidence(parent, parent.model, false)).toBeUndefined();
  });
});
