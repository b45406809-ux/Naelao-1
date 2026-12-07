import { describe, expect, it, vi } from "vitest";
import { DEFAULT_WORKING_MODEL, GLM_5_3_FLASH_MODEL, UTILITY_MODEL } from "@naelao/billing-core";
import { GatewayReasoner, DEPTH_MODELS } from "./reasoner.js";

describe("D06.M1.1.a default model", () => {
  it("keeps the shared working, utility, and delegation defaults aligned", () => {
    expect(DEFAULT_WORKING_MODEL).toBe(GLM_5_3_FLASH_MODEL);
    expect(UTILITY_MODEL).toBe(GLM_5_3_FLASH_MODEL);
    expect(Object.values(DEPTH_MODELS)).toEqual([GLM_5_3_FLASH_MODEL, GLM_5_3_FLASH_MODEL, GLM_5_3_FLASH_MODEL]);
  });

  it("dispatches the shared default when neither deps.model nor ctx.model is set", async () => {
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const request = JSON.parse(String(init?.body)) as { model?: string };
      expect(request.model).toBe(GLM_5_3_FLASH_MODEL.slice("openrouter/".length));
      return Response.json({ choices: [{ message: { role: "assistant", content: JSON.stringify({ action: "answer", text: "ok" }) }, finish_reason: "stop" }], usage: { prompt_tokens: 2, completion_tokens: 1 } });
    });
    const decision = await new GatewayReasoner({
      apiKey: "",
      gateway: { openRouterApiKey: "test-only" },
      ctx: { spaceId: "space", agentId: "agent" },
      fetcher,
      reserveInferenceCost: async ({ model }) => model === GLM_5_3_FLASH_MODEL,
      openRouterCapabilityEvidence: {
        id: "z-ai/glm-5.3-flash",
        model: GLM_5_3_FLASH_MODEL,
        name: "GLM 5.3 Flash",
        contextLength: 1_000_000,
        promptPriceUsdPerToken: 1e-7,
        completionPriceUsdPerToken: 3e-7,
        inputModalities: ["text"],
        outputModalities: ["text"],
        supportedParameters: ["tools"],
        catalogObservedAt: new Date().toISOString(),
      },
    }).decide({ goal: "answer", level: "L2", snapshot: {}, candidates: [], availableOperations: [] } as never);

    expect(decision).toEqual({ action: "answer", text: "ok" });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("refuses a model after dispatch admission reports a plan downgrade", async () => {
    const fetcher = vi.fn(async () => Response.json({ choices: [{ message: { content: "must not dispatch" } }] }));
    const reasoner = new GatewayReasoner({
      apiKey: "",
      gateway: { openRouterApiKey: "test-only" },
      ctx: { spaceId: "space", agentId: "agent", model: DEFAULT_WORKING_MODEL },
      model: DEFAULT_WORKING_MODEL,
      fetcher,
      openRouterCapabilityEvidence: {
        id: "z-ai/glm-5.3-flash", model: DEFAULT_WORKING_MODEL, name: "GLM",
        contextLength: 1_000_000, promptPriceUsdPerToken: 1e-7, completionPriceUsdPerToken: 3e-7,
        inputModalities: ["text"], outputModalities: ["text"], supportedParameters: ["tools"],
        catalogObservedAt: new Date().toISOString(),
      },
      reserveInferenceCost: async () => "model_not_in_plan",
    });
    const decision = await reasoner.decide({ goal: "answer", level: "L2", snapshot: {}, candidates: [], availableOperations: [] } as never);
    expect(decision).toMatchObject({ action: "answer", text: expect.stringContaining("model_not_in_plan") });
    expect(decision).toMatchObject({ text: expect.stringContaining("No inference was sent") });
    expect(fetcher).not.toHaveBeenCalled();
  });
});
