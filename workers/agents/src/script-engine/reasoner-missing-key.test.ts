import { describe, expect, it, vi } from "vitest";
import { DEFAULT_WORKING_MODEL } from "@naelao/billing-core";
import { GatewayReasoner } from "./reasoner.js";

describe("D06.M1.3.b missing OpenRouter key", () => {
  it("fails before network or Workers AI with the exact reason code", async () => {
    const fetcher = vi.fn<typeof fetch>();
    const localCompletion = vi.fn();
    const model = DEFAULT_WORKING_MODEL;
    const reasoner = new GatewayReasoner({
      apiKey: "", gateway: {}, ctx: { spaceId: "space", agentId: "agent", model }, model,
      localCompletion,
      openRouterCapabilityEvidence: {
        id: model.slice("openrouter/".length), model, name: "GLM", contextLength: 1_000_000,
        promptPriceUsdPerToken: 1e-7, completionPriceUsdPerToken: 3e-7,
        inputModalities: ["text"], outputModalities: ["text"], supportedParameters: ["tools"],
        catalogObservedAt: new Date().toISOString(),
      },
      fetcher,
    });

    const result = await reasoner.decide({ goal: "answer", level: "L2", snapshot: {}, candidates: [], availableOperations: [] } as never);

    expect(result).toEqual({ action: "give_up", reason: "openrouter_key_missing: OpenRouter API key is not configured" });
    expect(fetcher).not.toHaveBeenCalled();
    expect(localCompletion).not.toHaveBeenCalled();
  });
});
