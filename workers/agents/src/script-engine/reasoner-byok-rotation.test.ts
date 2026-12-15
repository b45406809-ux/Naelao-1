import { describe, expect, it, vi } from "vitest";
import { DEFAULT_WORKING_MODEL } from "@naelao/billing-core";
import { GatewayReasoner } from "./reasoner.js";

const model = DEFAULT_WORKING_MODEL;
const evidence = {
  id: model.slice("openrouter/".length), model, name: "GLM", contextLength: 1_000_000,
  promptPriceUsdPerToken: 1e-7, completionPriceUsdPerToken: 3e-7,
  inputModalities: ["text"], outputModalities: ["text"], supportedParameters: ["tools"],
  catalogObservedAt: new Date().toISOString(),
};

function makeReasoner(fetcher: typeof fetch) {
  return new GatewayReasoner({
    apiKey: "", gateway: { openRouterApiKey: "platform-secret", openRouterApiKeys: ["space-key-one", "space-key-two"] },
    ctx: { spaceId: "space", agentId: "agent", model }, model, openRouterCapabilityEvidence: evidence, fetcher,
  });
}

async function ask(reasoner: GatewayReasoner) {
  return reasoner.decide({ goal: "hi?", level: "L2", snapshot: {}, candidates: [], availableOperations: [] } as never);
}

describe("D06.M1.3.a Space BYOK rotation", () => {
  it("uses Space keys in order after 401 and never falls back to the platform key", async () => {
    const auth: string[] = [];
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      auth.push(new Headers(init?.headers).get("authorization") ?? "");
      return auth.length === 1
        ? Response.json({ error: { message: "invalid api key" } }, { status: 401 })
        : Response.json({ choices: [{ message: { content: JSON.stringify({ action: "answer", text: "ok" }) }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
    });
    await ask(makeReasoner(fetcher));
    expect(auth).toEqual(["Bearer space-key-one", "Bearer space-key-two"]);
    expect(auth).not.toContain("Bearer platform-secret");
  });

  it("does not rotate Space keys on 5xx", async () => {
    const auth: string[] = [];
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      auth.push(new Headers(init?.headers).get("authorization") ?? "");
      return Response.json({ error: { message: "upstream unavailable" } }, { status: 503 });
    });
    const result = await ask(makeReasoner(fetcher));
    expect(auth.length).toBeGreaterThan(0);
    expect(new Set(auth)).toEqual(new Set(["Bearer space-key-one"]));
    expect(result.action).toBe("give_up");
  }, 10_000);

  it("rotates on credit failure but gives up after Space keys without a platform call", async () => {
    const auth: string[] = [];
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      auth.push(new Headers(init?.headers).get("authorization") ?? "");
      return Response.json({ error: { message: "payment required: credits exhausted" } }, { status: 402 });
    });
    const result = await ask(makeReasoner(fetcher));
    expect(auth).toEqual(["Bearer space-key-one", "Bearer space-key-two"]);
    expect(result.action).toBe("give_up");
  });

  it("redacts an echoed authorization header from final error detail", async () => {
    const fetcher = vi.fn(async () => Response.json({ error: { message: "bad auth: Bearer space-key-one; rejected space-key-two" } }, { status: 400 }));
    const result = await ask(makeReasoner(fetcher));
    expect(result.action).toBe("give_up");
    if (result.action !== "give_up") throw new Error("expected give_up");
    expect(result.reason).not.toContain("space-key-one");
    expect(result.reason).not.toContain("space-key-two");
    expect(result.reason).not.toContain("platform-secret");
    expect(result.reason).toContain("[redacted]");
  });
});
