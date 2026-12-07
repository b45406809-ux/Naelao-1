import { describe, expect, it, vi } from "vitest";
import { DEFAULT_WORKING_MODEL, openRouterRoutingForSpeed } from "@naelao/billing-core";
import { GatewayReasoner } from "./reasoner.js";

describe("D06.M1.2.b speed error guidance", () => {
  it("names the selected tier and suggests Standard after a no-endpoints 404", async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ error: { message: "No endpoints found for this request" } }), { status: 404 }));
    const reasoner = new GatewayReasoner({
      apiKey: "",
      gateway: { openRouterApiKey: "test-only" },
      ctx: { spaceId: "space", agentId: "agent", model: DEFAULT_WORKING_MODEL },
      model: DEFAULT_WORKING_MODEL,
      speedLevel: "fast",
      providerRouting: openRouterRoutingForSpeed("fast"),
      openRouterCapabilityEvidence: {
        id: "z-ai/glm-5.3-flash", model: DEFAULT_WORKING_MODEL, name: "GLM",
        contextLength: 1_000_000, promptPriceUsdPerToken: 1e-7, completionPriceUsdPerToken: 3e-7,
        inputModalities: ["text"], outputModalities: ["text"], supportedParameters: ["tools"],
        catalogObservedAt: new Date().toISOString(),
      },
      fetcher,
    });

    const decision = await reasoner.decide({ goal: "answer", level: "L2", snapshot: {}, candidates: [], availableOperations: [] } as never);

    expect(decision).toMatchObject({ action: "give_up", reason: "OpenRouter has no endpoints for Fast speed right now. Choose Standard speed and retry." });
    expect(fetcher).toHaveBeenCalledOnce();
  });
});
