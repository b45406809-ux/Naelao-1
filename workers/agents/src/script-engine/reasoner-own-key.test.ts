import { describe, expect, it, vi } from "vitest";
import { DEFAULT_WORKING_MODEL as model } from "@naelao/billing-core";
import { GatewayReasoner } from "./reasoner.js";

const evidence = {
  id: model.slice("openrouter/".length), model, name: "GLM", contextLength: 1_000_000,
  promptPriceUsdPerToken: 1e-7, completionPriceUsdPerToken: 3e-7,
  inputModalities: ["text"], outputModalities: ["text"], supportedParameters: ["tools"],
  catalogObservedAt: new Date().toISOString(),
};

describe("the Space's own key is refused", () => {
  const ask = async (own: boolean, status: number) => {
    const told = vi.fn();
    const fetcher = vi.fn(async () => new Response("no", { status }));
    const reasoner = new GatewayReasoner({
      apiKey: "", gateway: { openRouterApiKey: "k", ...(own ? { openRouterOwnKey: true } : {}) },
      ctx: { spaceId: "s", agentId: "a", model }, model, openRouterCapabilityEvidence: evidence, fetcher, onOwnKeyFailure: told,
    });
    const decision = await reasoner.decide({ goal: "hi", level: "L2", snapshot: {}, candidates: [], availableOperations: [] } as never);
    return { decision, told };
  };

  it("says so plainly and tells the admins", async () => {
    const { decision, told } = await ask(true, 402);
    expect(decision).toMatchObject({ action: "give_up", reason: expect.stringMatching(/^own_openrouter_key_out_of_credit: /) });
    expect(told).toHaveBeenCalledWith("own_openrouter_key_out_of_credit");
  });

  it("leaves a refusal of Naelao's key as it was", async () => {
    const { decision, told } = await ask(false, 401);
    expect(decision).toMatchObject({ action: "give_up", reason: expect.stringContaining("reasoner gateway error 401") });
    expect(told).not.toHaveBeenCalled();
  });
});
