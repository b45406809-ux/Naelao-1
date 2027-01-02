import { describe, expect, it, vi } from "vitest";
import { DEFAULT_WORKING_MODEL } from "@naelao/billing-core";
import type { OpenRouterModelCandidate } from "./openrouter-model-catalog.js";
import { platformModelAllowedForCurrentPlan, recheckPlatformModelPlan, resolveRunModel } from "./run-model.js";

const model = "openrouter/google/gemini-4-hydrogen";
const evidence: OpenRouterModelCandidate = {
  id: "google/gemini-4-hydrogen", model, name: "Gemini", payer: "platform", payerPlan: "growth",
  promptPriceUsdPerToken: 1e-7, completionPriceUsdPerToken: 3e-7,
  inputModalities: ["text"], outputModalities: ["text"], supportedParameters: ["tools"],
};

describe("D06.M1.1.b run model admission", () => {
  it("applies explicit message, then Space, then shared default precedence", () => {
    expect(resolveRunModel()).toBe(DEFAULT_WORKING_MODEL);
    expect(resolveRunModel(undefined, "openrouter/space/model")).toBe("openrouter/space/model");
    expect(resolveRunModel("openrouter/message/model", "openrouter/space/model")).toBe("openrouter/message/model");
    expect(resolveRunModel(null, "openrouter/space/model")).toBe("openrouter/space/model");
  });

  it("rejects platform model evidence after the current plan no longer admits it", async () => {
    expect(platformModelAllowedForCurrentPlan(model, evidence, "growth")).toBe(true);
    expect(platformModelAllowedForCurrentPlan(model, evidence, "free")).toBe(false);
    const fetchBilling = vi.fn(async () => Response.json({ plan_tier: "free" }));
    await expect(recheckPlatformModelPlan({ fetchBilling, headers: {}, spaceId: "space-a", model, evidence })).resolves.toBe(false);
    expect(fetchBilling).toHaveBeenCalledOnce();
  });

  it("asks once more when the billing request fails", async () => {
    const fetchBilling = vi.fn().mockResolvedValueOnce(new Response(null, { status: 500 })).mockResolvedValueOnce(Response.json({ plan_tier: "growth" }));
    await expect(recheckPlatformModelPlan({ fetchBilling, headers: {}, spaceId: "space-a", model, evidence })).resolves.toBe(true);
  });

  it("fails closed when current plan evidence cannot be read", async () => {
    await expect(recheckPlatformModelPlan({ fetchBilling: async () => new Response(null, { status: 503 }), headers: {}, spaceId: "space-a", model, evidence })).resolves.toBe(false);
  });
});
