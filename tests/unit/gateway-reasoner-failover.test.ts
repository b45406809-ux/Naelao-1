import { describe, it, expect, vi, afterEach } from "vitest";
import { GatewayReasoner } from "../../workers/agents/src/script-engine/reasoner.js";
import { normalizeUniversalResponse, buildUniversalBody } from "../../workers/agents/src/shared/ai-client.js";
import type { ObserveSnapshot } from "../../workers/agents/src/script-engine/types.js";

// Model-free compatibility fixtures for response normalization and the active OpenRouter
// reasoner path. Fetch is always stubbed below; these tests never call a provider.

const SNAPSHOT: ObserveSnapshot = { type: "compute", timestamp: Date.now(), fingerprint: "fp1" };
const DECIDE_INPUT = {
  goal: "test goal",
  level: "L2" as const,
  snapshot: SNAPSHOT,
  candidates: [],
  availableOperations: ["script.run"],
};

function openRouterResponse(): Response {
  return new Response(JSON.stringify({
    choices: [{ message: { role: "assistant", content: JSON.stringify({ action: "answer", text: "OpenRouter answered" }) }, finish_reason: "stop" }],
    usage: { prompt_tokens: 120, completion_tokens: 30 },
  }), { status: 200 });
}

function workersAiGatewayResponse(): Response {
  return new Response(JSON.stringify({
    result: { response: JSON.stringify({ action: "answer", text: "workers-ai answered" }), usage: { prompt_tokens: 80, completion_tokens: 25 } },
    success: true,
  }), { status: 200 });
}

function openAiGatewayResponse(): Response {
  return new Response(JSON.stringify({
    choices: [{ message: { content: JSON.stringify({ action: "answer", text: "openai answered" }) } }],
    usage: { prompt_tokens: 50, completion_tokens: 20 },
  }), { status: 200 });
}

const MODEL = "openrouter/z-ai/glm-5.3-flash";
const CAPABILITY = {
  id: "z-ai/glm-5.3-flash", model: MODEL, name: "GLM 5.3 Flash", contextLength: 262_144,
  promptPriceUsdPerToken: 1e-7, completionPriceUsdPerToken: 3e-7,
  inputModalities: ["text"], outputModalities: ["text"], supportedParameters: ["tools"],
  catalogObservedAt: new Date().toISOString(),
};
const reasoner = (model = MODEL) => new GatewayReasoner({
  apiKey: "test-only", gateway: { openRouterApiKey: "test-only" },
  ctx: { spaceId: "s1", model }, model,
  openRouterCapabilityEvidence: model === MODEL ? CAPABILITY : undefined,
});

afterEach(() => {
  vi.restoreAllMocks();
});

// ── inferProvider unit tests ──────────────────────────────────────────────────

// inferProvider is GONE. The AI REST API (2026-05-21 migration) takes one flat OpenAI-shaped
// body and selects the provider from the model string alone, so there is no per-provider request
// translation left to infer anything for.

describe("normalizeUniversalResponse", () => {
  it("extracts text + usage from Anthropic-format response", () => {
    const result = normalizeUniversalResponse({
      content: [{ type: "text", text: "hello" }],
      usage: { input_tokens: 10, output_tokens: 5 },
    });
    expect(result.text).toBe("hello");
    expect(result.usage).toEqual({ input_tokens: 10, output_tokens: 5 });
  });

  it("extracts text + usage from Workers AI-format response (prompt_tokens → input_tokens)", () => {
    const result = normalizeUniversalResponse({
      result: { response: "hi there", usage: { prompt_tokens: 8, completion_tokens: 3 } },
      success: true,
    });
    expect(result.text).toBe("hi there");
    expect(result.usage).toEqual({ input_tokens: 8, output_tokens: 3 });
  });

  it("extracts text + usage from OpenAI-format response", () => {
    const result = normalizeUniversalResponse({
      choices: [{ message: { content: "hello openai" } }],
      usage: { prompt_tokens: 12, completion_tokens: 6 },
    });
    expect(result.text).toBe("hello openai");
    expect(result.usage).toEqual({ input_tokens: 12, output_tokens: 6 });
  });

  it("returns empty text and undefined usage for an unknown format", () => {
    const result = normalizeUniversalResponse({ unexpected: "shape" });
    expect(result.text).toBe("");
    expect(result.usage).toBeUndefined();
  });
});

// ── buildUniversalBody unit tests ─────────────────────────────────────────────

describe("buildUniversalBody — AI REST API shape", () => {
  const base = {
    apiKey: "k",
    gatewayOpts: { accountId: "acc", gatewayId: "gw" },
    ctx: { spaceId: "s1" },
  };

  it("emits one flat body, never the old ordered providers array", () => {
    const body = JSON.parse(buildUniversalBody({
      ...base,
      query: { model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast", max_tokens: 100, system: "sys", messages: [{ role: "user", content: "hi" }] },
    }));
    expect(body.providers).toBeUndefined();
    expect(body.model).toBe("@cf/meta/llama-3.3-70b-instruct-fp8-fast");
    expect(body.messages).toEqual([
      { role: "system", content: "sys" },
      { role: "user", content: "hi" },
    ]);
  });

  it("passes the model string through untouched — it alone selects the provider", () => {
    for (const model of ["@cf/meta/llama-3.3-70b-instruct-fp8-fast", "anthropic/claude-sonnet-4", "openai/gpt-4.1"]) {
      const body = JSON.parse(buildUniversalBody({
        ...base,
        query: { model, max_tokens: 10, system: "s", messages: [] },
      }));
      expect(body.model).toBe(model);
    }
  });

  it("declares tools in the OpenAI function shape and forces a call", () => {
    const body = JSON.parse(buildUniversalBody({
      ...base,
      query: { model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast", max_tokens: 10, system: "s", messages: [] },
      tools: [{ name: "answer", description: "Answer", parameters: { type: "object", properties: {} } }],
    }));
    expect(body.tools[0]).toMatchObject({ type: "function", function: { name: "answer" } });
    expect(body.tool_choice).toBe("required");
  });

  it("fallbacks no longer ride in the body — the endpoint takes ONE model", () => {
    // Cross-provider failover moved to gateway-level configuration. The parameter is still
    // accepted so no call site silently changes meaning, but it must not appear on the wire.
    const body = JSON.parse(buildUniversalBody({
      ...base,
      query: { model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast", max_tokens: 10, system: "s", messages: [] },
      fallbacks: [{ model: "anthropic/claude-sonnet-4", apiKey: "k2" }],
    }));
    expect(body.providers).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain("claude-sonnet-4");
  });
});

describe("GatewayReasoner — OpenRouter endpoint", () => {
  it("posts to the OpenRouter chat-completions endpoint", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(openRouterResponse());
    await reasoner().decide(DECIDE_INPUT);
    const calledUrl = String(fetchSpy.mock.calls[0]![0] as string);
    expect(calledUrl).toBe("https://openrouter.ai/api/v1/chat/completions");
    fetchSpy.mockRestore();
  });

  it("sends a flat body with the model, not a providers array", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(openRouterResponse());
    await reasoner().decide(DECIDE_INPUT);
    const bodyStr = (fetchSpy.mock.calls[0]![1] as RequestInit).body as string;
    const body = JSON.parse(bodyStr) as { providers?: unknown; model: string };
    expect(body.providers).toBeUndefined();
    expect(body.model).toBe("z-ai/glm-5.3-flash");
    fetchSpy.mockRestore();
  });

  it("parses the OpenRouter response and sets lastUsage", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(openRouterResponse());
    const client = reasoner();
    const decision = await client.decide(DECIDE_INPUT);
    expect(decision).toEqual({ action: "answer", text: "OpenRouter answered" });
    expect(client.lastUsage).toEqual({ input_tokens: 120, output_tokens: 30 });
  });

  it("refuses a retired Workers AI chat model before fetch", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(workersAiGatewayResponse());
    const decision = await reasoner("@cf/meta/llama-3.1-8b-instruct").decide(DECIDE_INPUT);
    expect(decision).toMatchObject({ action: "give_up", reason: expect.stringContaining("model_unsupported") });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("refuses an unscoped OpenAI model before fetch", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(openAiGatewayResponse());
    const fetchSpy = vi.mocked(globalThis.fetch);
    const decision = await reasoner("gpt-4o").decide(DECIDE_INPUT);
    expect(decision).toMatchObject({ action: "give_up", reason: expect.stringContaining("model_unsupported") });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  // 503 is transient, so the reasoner now waits and retries before giving up (see retryDelayMs) —
  // this asserts BOTH halves: that it really does retry, and that a persistent failure still
  // surfaces the provider's own words rather than looping forever.
  it("retries a persistent 503, then gives up with the gateway's own explanation", async () => {
    // A fresh Response per call: mockResolvedValue would return the SAME instance every time,
    // and a Response body can only be read once — the retry's own .text() read would find it
    // already consumed by the first attempt's read, which real fetch() never does.
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(
      async () => new Response("upstream unavailable", { status: 503 })
    );
    const client = reasoner();
    const decision = await client.decide(DECIDE_INPUT);
    // The gateway's own explanation is included — a bare status code is nearly undebuggable.
    expect(decision).toMatchObject({ action: "give_up" });
    expect((decision as { reason: string }).reason).toContain("503");
    expect((decision as { reason: string }).reason).toContain("upstream unavailable");
    expect(spy).toHaveBeenCalledTimes(3); // the original call plus MAX_TRANSIENT_RETRIES
  }, 20_000);

  it("gives up on a network error to the gateway", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("gateway unreachable"));
    const decision = await reasoner().decide(DECIDE_INPUT);
    expect(decision).toEqual({ action: "give_up", reason: "reasoner gateway network error: gateway unreachable" });
  });
});
