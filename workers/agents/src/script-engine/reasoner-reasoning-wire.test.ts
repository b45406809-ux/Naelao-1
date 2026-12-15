import { describe, expect, it, vi } from "vitest";
import { DEFAULT_WORKING_MODEL } from "@naelao/billing-core";
import { GatewayReasoner } from "./reasoner.js";

const evidence = {
  id: "z-ai/glm-5.3-flash", model: DEFAULT_WORKING_MODEL, name: "GLM",
  contextLength: 1_000_000, promptPriceUsdPerToken: 1e-7, completionPriceUsdPerToken: 3e-7,
  inputModalities: ["text"], outputModalities: ["text"], supportedParameters: ["tools"],
  catalogObservedAt: new Date().toISOString(),
};

function makeReasoner(fetcher: typeof fetch, level: "light" | "deep") {
  return new GatewayReasoner({
    apiKey: "",
    gateway: { openRouterApiKey: "test-only" },
    ctx: { spaceId: "space", agentId: "agent", model: DEFAULT_WORKING_MODEL },
    model: DEFAULT_WORKING_MODEL,
    openRouterCapabilityEvidence: evidence,
    reasoning: { param: "openrouter_reasoning", level },
    fetcher,
  });
}

describe("D06.M1.2.c reasoning wire shape", () => {
  it.each([
    ["light", { effort: "low" }],
    ["deep", { enabled: true }],
  ] as const)("sends %s reasoning with enough output headroom", async (level, expectedReasoning) => {
    let sent: Record<string, unknown> | undefined;
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      sent = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return Response.json({ choices: [{ message: { content: JSON.stringify({ action: "answer", text: "ok" }) }, finish_reason: "stop" }], usage: { prompt_tokens: 2, completion_tokens: 1 } });
    });

    await makeReasoner(fetcher, level).decide({ goal: "answer", level: "L2", snapshot: {}, candidates: [], availableOperations: [] } as never);

    expect(sent?.reasoning).toEqual(expectedReasoning);
    expect(sent?.max_tokens).toBe(8_000);
  });

  it("preserves headroom and makes the optional reasoning drop explicit on compatibility retry", async () => {
    const requests: Array<Record<string, unknown>> = [];
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      requests.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return requests.length === 1
        ? Response.json({ error: { message: "unsupported reasoning field" } }, { status: 400 })
        : Response.json({ choices: [{ message: { content: JSON.stringify({ action: "answer", text: "ok" }) }, finish_reason: "stop" }], usage: { prompt_tokens: 2, completion_tokens: 1 } });
    });

    const decision = await makeReasoner(fetcher, "deep").decide({ goal: "answer", level: "L2", snapshot: {}, candidates: [], availableOperations: [] } as never);

    expect(decision).toEqual({ action: "answer", text: "ok" });
    expect(requests).toHaveLength(2);
    expect(requests[0]).toMatchObject({ reasoning: { enabled: true }, max_tokens: 8_000 });
    expect(requests[1]).not.toHaveProperty("reasoning");
    expect(requests[1]?.max_tokens).toBe(8_000);
  });
});
