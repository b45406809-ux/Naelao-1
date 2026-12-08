import { describe, it, expect, vi } from "vitest";
import { GatewayReasoner } from "../../workers/agents/src/script-engine/reasoner.js";
import {
  buildUniversalBody,
  openRouterChatHeaders,
  openRouterChatUrl,
  canAuthenticateLlm,
} from "../../workers/agents/src/shared/ai-client.js";

const TEST_KEY = "synthetic-openrouter-key";
const MODEL = "openrouter/test/planner";
const EVIDENCE = {
  id: "test/planner",
  model: MODEL,
  name: "Synthetic planner candidate",
  contextLength: 200_000,
  promptPriceUsdPerToken: 0,
  completionPriceUsdPerToken: 0,
  inputModalities: ["text"],
  outputModalities: ["text"],
  supportedParameters: ["tools"],
  catalogObservedAt: new Date().toISOString(),
};

describe("OpenRouter chat contract", () => {
  it("uses the single OpenRouter endpoint and bearer key", () => {
    expect(openRouterChatUrl()).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(openRouterChatHeaders({ openRouterApiKey: TEST_KEY })).toEqual({
      "content-type": "application/json",
      authorization: `Bearer ${TEST_KEY}`,
    });
  });

  it("requires an OpenRouter key; obsolete Cloudflare gateway fields do not authorize chat", () => {
    expect(canAuthenticateLlm({ openRouterApiKey: TEST_KEY })).toBe(true);
    expect(canAuthenticateLlm({})).toBe(false);
    expect(canAuthenticateLlm({ cfApiToken: "synthetic-cf-token", aigToken: "synthetic-aig-token" } as never)).toBe(false);
  });

  it("builds the OpenRouter body without putting credentials in it", () => {
    const body = JSON.parse(buildUniversalBody({
      ctx: { spaceId: "synthetic-space" },
      query: { model: "test/planner", max_tokens: 64, system: "system prompt", messages: [{ role: "user", content: "hello" }] },
    }));
    expect(body.model).toBe("test/planner");
    expect(body.messages).toEqual([
      { role: "system", content: "system prompt" },
      { role: "user", content: "hello" },
    ]);
    expect(JSON.stringify(body)).not.toContain(TEST_KEY);
    expect(body.provider).toBeDefined();
  });
});

describe("GatewayReasoner external answer authentication", () => {
  const answerInput = { question: "What is published?", sources: [{ title: "Fixture", content: "Synthetic public text." }] };

  it("fails closed without a key and sends no request", async () => {
    const fetcher = vi.fn();
    const reasoner = new GatewayReasoner({
      ctx: { spaceId: "synthetic-space" },
      model: MODEL,
      gateway: {},
      openRouterCapabilityEvidence: EVIDENCE,
      fetcher,
    });
    await expect(reasoner.answerExternal(answerInput)).rejects.toThrow("openrouter_key_missing");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("uses the keyed OpenRouter path with fresh synthetic capability evidence", async () => {
    const fetcher = vi.fn(async () => Response.json({
      choices: [{ message: { content: "The published fixture says hello." } }],
      usage: { prompt_tokens: 5, completion_tokens: 5 },
    }));
    const reasoner = new GatewayReasoner({
      ctx: { spaceId: "synthetic-space" },
      model: MODEL,
      gateway: { openRouterApiKey: TEST_KEY },
      openRouterCapabilityEvidence: EVIDENCE,
      fetcher,
    });
    const result = await reasoner.answerExternal(answerInput);
    expect(result.text).toBe("The published fixture says hello.");
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(new Headers(init.headers).get("authorization")).toBe(`Bearer ${TEST_KEY}`);
    expect(String(init.body)).not.toContain(TEST_KEY);
    expect(JSON.parse(String(init.body)).model).toBe("test/planner");
  });
});
