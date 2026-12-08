import { describe, expect, it } from "vitest";
import { mayRetryGroupGuestFallback } from "../group-guest-model.js";

describe("group guest fallback admission", () => {
  const primary = {
    id: "vendor/primary", model: "openrouter/vendor/primary", name: "Primary", contextLength: 262_144,
    inputModalities: ["text"], outputModalities: ["text"], supportedParameters: ["tools"],
    promptPriceUsdPerToken: 0.000002, completionPriceUsdPerToken: 0.000004,
    catalogObservedAt: new Date().toISOString(), payer: "platform" as const, payerPlan: "pro",
  };
  const fallback = {
    model: "openrouter/vendor/fallback",
    evidence: { ...primary, id: "vendor/fallback", model: "openrouter/vendor/fallback", name: "Fallback",
      promptPriceUsdPerToken: 0.000001, completionPriceUsdPerToken: 0.000003 },
  };

  it("retries a cheaper fallback for caller quota or Project spend denial only", () => {
    expect(mayRetryGroupGuestFallback("project_spend_cap_reached", primary, fallback)).toBe(true);
    expect(mayRetryGroupGuestFallback("plan_token_quota_reached", primary, fallback)).toBe(true);
    expect(mayRetryGroupGuestFallback("provider_error", primary, fallback)).toBe(false);
    expect(mayRetryGroupGuestFallback(false, primary, fallback)).toBe(false);
  });

  it("fails closed when either model evidence is invalid or fallback identity differs", () => {
    expect(mayRetryGroupGuestFallback("project_spend_cap_reached", undefined, fallback)).toBe(false);
    expect(mayRetryGroupGuestFallback("project_spend_cap_reached", primary, {
      ...fallback, model: "openrouter/vendor/not-the-evidence",
    })).toBe(false);
  });
});
