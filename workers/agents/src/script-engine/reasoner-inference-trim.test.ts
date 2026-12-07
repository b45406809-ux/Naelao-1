import { describe, expect, it, vi } from "vitest";
import { GatewayReasoner } from "./reasoner.js";

describe("per-call hold trim", () => {
  it("reports the provider usage of each reserved call to the host", async () => {
    const fetcher = vi.fn(async () => {
      order.push("dispatch");
      return Response.json({
      id: "gen-run-123",
      choices: [{ message: { role: "assistant", content: JSON.stringify({ action: "answer", text: "ok" }) }, finish_reason: "stop" }],
      usage: { prompt_tokens: 900, completion_tokens: 40, prompt_tokens_details: { cached_tokens: 600 }, cost: 0.00001 },
      });
    });
    const order: string[] = [];
    const inferenceCompleted = vi.fn(async () => { order.push("completed"); });
    const reserveInferenceCost = vi.fn(async (request: { serializedRequestBytes: number; maxOutputTokens: number }) => {
      order.push("reserved");
      expect(request.serializedRequestBytes).toBeGreaterThan(0);
      expect(request.maxOutputTokens).toBe(1500);
      return true;
    });
    const reasoner = new GatewayReasoner({
      apiKey: "", gateway: { openRouterApiKey: "test-only" },
      ctx: { spaceId: "space", agentId: "agent", model: "openrouter/z-ai/glm-5.3-flash" }, model: "openrouter/z-ai/glm-5.3-flash",
      openRouterCapabilityEvidence: { id: "z-ai/glm-5.3-flash", model: "openrouter/z-ai/glm-5.3-flash", name: "GLM", contextLength: 1_000_000, promptPriceUsdPerToken: 1e-7, completionPriceUsdPerToken: 3e-7,
        inputModalities: ["text"], outputModalities: ["text"], supportedParameters: ["tools"], catalogObservedAt: new Date().toISOString() },
      fetcher: fetcher as typeof globalThis.fetch,
      reserveInferenceCost,
      inferenceCompleted,
    } as never);
    await reasoner.decide({ goal: "answer", level: "L2", snapshot: {}, candidates: [], availableOperations: [] } as never);
    expect(inferenceCompleted).toHaveBeenCalledWith({ input_tokens: 900, output_tokens: 40, cached_input_tokens: 600, cost_usd: 0.00001, generation_id: "gen-run-123" });
    expect(reserveInferenceCost).toHaveBeenCalledOnce();
    expect(order).toEqual(["reserved", "dispatch", "completed"]);
  });

  it("preserves a generation id when provider usage omits its cost", async () => {
    const inferenceCompleted = vi.fn(async () => {});
    const model = "openrouter/z-ai/glm-5.3-flash";
    const reasoner = new GatewayReasoner({
      apiKey: "", gateway: { openRouterApiKey: "test-only" }, ctx: { spaceId: "space", agentId: "agent", model }, model,
      openRouterCapabilityEvidence: { id: "z-ai/glm-5.3-flash", model, name: "GLM", contextLength: 1_000_000,
        promptPriceUsdPerToken: 1e-7, completionPriceUsdPerToken: 3e-7, inputModalities: ["text"], outputModalities: ["text"],
        supportedParameters: ["tools"], catalogObservedAt: new Date().toISOString() },
      fetcher: (async () => Response.json({ id: "gen-missing-456",
        choices: [{ message: { role: "assistant", content: JSON.stringify({ action: "answer", text: "ok" }) }, finish_reason: "stop" }],
        usage: { prompt_tokens: 10, completion_tokens: 2 },
      })) as typeof globalThis.fetch,
      inferenceCompleted,
    } as never);
    await reasoner.decide({ goal: "answer", level: "L2", snapshot: {}, candidates: [], availableOperations: [] } as never);
    expect(reasoner.lastUsage).toEqual({ input_tokens: 10, output_tokens: 2, generation_id: "gen-missing-456" });
    expect(inferenceCompleted).toHaveBeenCalledWith({ input_tokens: 10, output_tokens: 2, generation_id: "gen-missing-456" });
  });

  it("falls back to accompanying prose for missing doing while retaining durable say", async () => {
    const fetcher = vi.fn(async () => Response.json({
      choices: [{ message: {
        role: "assistant", content: "Checking the existing project before making a change.",
        tool_calls: [{ id: "call-1", type: "function", function: { name: "Bash", arguments: JSON.stringify({ command: "pwd", say: "I found the project workspace." }) } }],
      }, finish_reason: "tool_calls" }],
    }));
    const model = "openrouter/z-ai/glm-5.3-flash";
    const reasoner = new GatewayReasoner({
      apiKey: "", gateway: { openRouterApiKey: "test-only" }, ctx: { spaceId: "space", agentId: "agent", model }, model,
      openRouterCapabilityEvidence: { id: "z-ai/glm-5.3-flash", model, name: "GLM", contextLength: 1_000_000,
        promptPriceUsdPerToken: 1e-7, completionPriceUsdPerToken: 3e-7, inputModalities: ["text"], outputModalities: ["text"],
        supportedParameters: ["tools"], catalogObservedAt: new Date().toISOString() },
      fetcher: fetcher as typeof globalThis.fetch,
    } as never);
    const decision = await reasoner.decide({ goal: "check project", level: "L2", snapshot: {}, candidates: [], availableOperations: [] } as never);
    expect(decision).toMatchObject({ action: "run", name: "Bash" });
    expect(reasoner.lastNarration).toBe("Checking the existing project before making a change.");
    expect(reasoner.lastMessage).toBe("I found the project workspace.");
  });
});
