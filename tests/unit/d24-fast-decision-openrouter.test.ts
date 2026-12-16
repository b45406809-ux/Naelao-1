import { describe, expect, it, vi } from "vitest";
import {
  CLEF_FLASH_MODEL,
  OPENROUTER_DECISIONS_ENDPOINT,
  SystemOneDecisionClient,
  resolveDecisionModel,
} from "../../packages/agent-sdk/src/fast-decision.ts";

// D24.M2.4 / D24-08: every System One decision goes to OpenRouter, and only to model ids the client accepts.
// Open (owner decision): the routing body in billing-core is for chat-completions models; the alpha
// decisions body is not a chat-completions body, so OPENROUTER_CHEAPEST_PROVIDER_ROUTING is not merged.

function decisionResponse() {
  return Response.json({
    id: "gen-dec-1",
    model: CLEF_FLASH_MODEL,
    answers: { decision: { type: "choice", choice: "yes", probabilities: { yes: 1, no: 0 }, confidence: 1 } },
    usage: { input_tokens: 10, output_tokens: 1, cost: 0.00001 },
  });
}

describe("System One decisions are OpenRouter-only (D24-08)", () => {
  it("sends every decision to the OpenRouter decisions endpoint and no other URL", async () => {
    const urls: string[] = [];
    const fetcher = vi.fn(async (input: string | URL | Request) => {
      urls.push(String(input));
      return decisionResponse();
    });
    const client = new SystemOneDecisionClient({ apiKey: "dummy-not-used", fetch: fetcher as unknown as typeof fetch });

    await client.choice({ state: "task", instructions: "choose", criteria: { yes: null, no: null }, policyCode: "test" });

    expect(urls).toEqual([OPENROUTER_DECISIONS_ENDPOINT]);
    expect(new URL(OPENROUTER_DECISIONS_ENDPOINT).hostname).toBe("openrouter.ai");
  });

  it("sends the Clef Flash model id in the decision body", async () => {
    const bodies: string[] = [];
    const fetcher = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      bodies.push(String(init?.body));
      return decisionResponse();
    });
    const client = new SystemOneDecisionClient({ fetch: fetcher as unknown as typeof fetch });

    await client.choice({ state: "task", instructions: "choose", criteria: { yes: null, no: null }, policyCode: "test" });

    expect(JSON.parse(bodies[0]!).model).toBe(CLEF_FLASH_MODEL);
  });

  it("accepts only OpenRouter model ids for decisions and refuses any other model", () => {
    expect(resolveDecisionModel()).toBe(CLEF_FLASH_MODEL);
    expect(() => resolveDecisionModel("https://evil.example/v1/model")).toThrow("system_one_unsupported_openrouter_model");
    expect(() => resolveDecisionModel("some-other-vendor/model")).toThrow("system_one_unsupported_openrouter_model");
  });
});
