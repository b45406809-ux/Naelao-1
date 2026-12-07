import { describe, expect, it, vi } from "vitest";
import { GatewayReasoner } from "./reasoner.js";

describe("per-call hold trim", () => {
  it("reports the provider usage of each reserved call to the host", async () => {
    const fetcher = vi.fn(async () => Response.json({
      choices: [{ message: { role: "assistant", content: JSON.stringify({ action: "answer", text: "ok" }) }, finish_reason: "stop" }],
      usage: { prompt_tokens: 900, completion_tokens: 40, prompt_tokens_details: { cached_tokens: 600 }, cost: 0.00001 },
    }));
    const order: string[] = [];
    const inferenceCompleted = vi.fn(async () => { order.push("completed"); });
    const reasoner = new GatewayReasoner({
      apiKey: "", gateway: { openRouterApiKey: "test-only" },
      ctx: { spaceId: "space", agentId: "agent", model: "openrouter/z-ai/glm-5.3-flash" }, model: "openrouter/z-ai/glm-5.3-flash",
      openRouterCapabilityEvidence: { id: "z-ai/glm-5.3-flash", model: "openrouter/z-ai/glm-5.3-flash", name: "GLM", contextLength: 1_000_000, promptPriceUsdPerToken: 1e-7, completionPriceUsdPerToken: 3e-7,
        inputModalities: ["text"], outputModalities: ["text"], supportedParameters: ["tools"], catalogObservedAt: new Date().toISOString() },
      fetcher: fetcher as typeof globalThis.fetch,
      reserveInferenceCost: async () => { order.push("reserved"); return true; },
      inferenceCompleted,
    } as never);
    await reasoner.decide({ goal: "answer", level: "L2", snapshot: {}, candidates: [], availableOperations: [] } as never);
    expect(inferenceCompleted).toHaveBeenCalledWith({ input_tokens: 900, output_tokens: 40, cached_input_tokens: 600, cost_usd: 0.00001 });
    expect(order).toEqual(["reserved", "completed"]);
  });
});
