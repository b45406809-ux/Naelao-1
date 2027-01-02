import { describe, expect, it } from "vitest";
import { OPENROUTER_CHEAPEST_PROVIDER_ROUTING, openRouterRoutingForSpeed } from "@naelao/billing-core";
import {
  buildUniversalBody,
  byokKeyFieldForModel,
  byokProviderForModel,
  authorizedFailoversForModel,
  canAuthenticateLlm,
  isCompatProviderModel,
  isOpenRouterModel,
  openRouterChatHeaders,
  openRouterChatUrl,
  openRouterModelId,
  normalizeUniversalResponse,
  type GatewayOpts,
} from "./ai-client";

const creds: GatewayOpts = { openRouterApiKey: "or-secret" };

describe("OpenRouter direct routing", () => {
  it("maps the model prefix to the OpenRouter key and strips it for the wire", () => {
    expect(byokKeyFieldForModel("openrouter/vendor/model-id")).toBe("openRouterApiKey");
    expect(byokProviderForModel("openrouter/vendor/model-id")).toBe("openrouter");
    expect(isCompatProviderModel("openrouter/vendor/model-id")).toBe(true);
    expect(isOpenRouterModel("openrouter/vendor/model-id")).toBe(true);
    expect(openRouterModelId("openrouter/vendor/model-id")).toBe("vendor/model-id");
  });

  it("requires the OpenRouter key and sends it directly to openrouter.ai, with no gateway headers", () => {
    expect(canAuthenticateLlm({})).toBe(false);
    expect(canAuthenticateLlm(creds)).toBe(true);
    expect(openRouterChatUrl()).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(openRouterChatHeaders(creds)).toEqual({ "content-type": "application/json", authorization: "Bearer or-secret" });
  });

  it("never applies a platform-paid cross-provider failover to an owner BYOK model", () => {
    const chain = [{ model: "openrouter/other/model", apiKey: "platform-key" }];
    expect(authorizedFailoversForModel("openrouter/vendor/model", chain)).toEqual([]);
  });
});

describe("OpenRouter cheapest-provider routing in the request body", () => {
  it("always includes price-sorted routing and the stripped model id", () => {
    const body = JSON.parse(buildUniversalBody({ ctx: {} as never,
      query: { model: "z-ai/glm-5.3-flash", max_tokens: 10, system: "s", messages: [{ role: "user", content: "hi" }] } }));
    expect(body.provider).toEqual({ ...OPENROUTER_CHEAPEST_PROVIDER_ROUTING.provider, data_collection: "deny", zdr: true });
    expect(body.model).toBe("z-ai/glm-5.3-flash");
  });
});

describe("T0 (D06.8.4): run id on the chat body", () => {
  const query = { model: "z-ai/glm-5.3-flash", max_tokens: 10, system: "s", messages: [{ role: "user" as const, content: "hi" }] };
  it("sends session_id equal to the run token, stable across calls in one run", () => {
    const ctx = { spaceId: "space-1", sessionId: "run-0123456789abcdef" };
    const first = JSON.parse(buildUniversalBody({ ctx, query }));
    const second = JSON.parse(buildUniversalBody({ ctx, query }));
    expect(first.session_id).toBe("run-0123456789abcdef");
    expect(second.session_id).toBe(first.session_id);
  });
  it("caps the token at 128 characters, like the existing user field", () => {
    const body = JSON.parse(buildUniversalBody({ ctx: { spaceId: "s", sessionId: "x".repeat(200) }, query }));
    expect(body.session_id).toHaveLength(128);
  });
  it("omits session_id when no run token is known", () => {
    expect(JSON.parse(buildUniversalBody({ ctx: { spaceId: "s" }, query }))).not.toHaveProperty("session_id");
  });
});

describe("OpenRouter assistant reasoning context", () => {
  it("preserves opaque reasoning_details and the assistant tool turn for an in-memory follow-up", () => {
    const detail = { type: "reasoning.encrypted", data: "opaque-provider-payload", id: "r1", index: 0 };
    const toolCall = { id: "call-1", type: "function", function: { name: "Bash", arguments: JSON.stringify({ command: "true" }) } };
    const parsed = normalizeUniversalResponse({ choices: [{ message: {
      role: "assistant", content: null, reasoning_details: [detail], tool_calls: [toolCall],
    } }] });
    expect(parsed.assistantMessage).toEqual({ role: "assistant", content: null, reasoning_details: [detail], tool_calls: [toolCall] });
    expect(parsed.text).toBe("");
  });
});

describe("OpenRouter usage normalization", () => {
  it("captures cached prompt tokens and the measured provider cost", () => {
    expect(normalizeUniversalResponse({ choices: [{ message: { content: "ok" } }], usage: {
      prompt_tokens: 100, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 75 }, cost: 0.00002,
    } }).usage).toEqual({ input_tokens: 100, output_tokens: 10, cached_input_tokens: 75, cost_usd: 0.00002 });
  });

  it("preserves the OpenRouter generation id beside usage receipts", () => {
    expect(normalizeUniversalResponse({ id: "gen-price-123", choices: [{ message: { content: "ok" } }], usage: {
      prompt_tokens: 100, completion_tokens: 10,
    } }).usage).toEqual({ input_tokens: 100, output_tokens: 10, generation_id: "gen-price-123" });
  });

  it("drops impossible cached token counts", () => {
    expect(normalizeUniversalResponse({ choices: [{ message: { content: "ok" } }], usage: {
      prompt_tokens: 5, completion_tokens: 1, prompt_tokens_details: { cached_tokens: 6 },
    } }).usage).toEqual({ input_tokens: 5, output_tokens: 1 });
  });
});

describe("speed tiers and GLM thinking in the request body", () => {
  const query = { model: "z-ai/glm-5.3-flash", max_tokens: 10, system: "s", messages: [{ role: "user", content: "hi" }] };
  it("uses the caller's speed-tier routing instead of the default", () => {
    const body = JSON.parse(buildUniversalBody({ ctx: {} as never, query,
      providerRouting: { provider: { sort: "throughput", require_parameters: true, quantizations: ["fp8"] } } }));
    expect(body.provider).toEqual({ sort: "throughput", require_parameters: true, quantizations: ["fp8"], data_collection: "deny", zdr: true });
  });
  it("serializes each product speed tier's routing without dropping provider caps", () => {
    for (const tier of ["standard", "fast", "very_fast", "ultra"] as const) {
      const routing = openRouterRoutingForSpeed(tier);
      const body = JSON.parse(buildUniversalBody({ ctx: {} as never, query,
        providerRouting: routing }));
      expect(body.provider).toEqual({ ...routing.provider, data_collection: "deny", zdr: true });
    }
  });
  it("maps light thinking to a low effort and deep thinking to enabled reasoning", () => {
    const light = JSON.parse(buildUniversalBody({ ctx: {} as never, query, reasoning: { param: "openrouter_reasoning", level: "light" } }));
    expect(light.reasoning).toEqual({ effort: "low" });
    const deep = JSON.parse(buildUniversalBody({ ctx: {} as never, query, reasoning: { param: "openrouter_reasoning", level: "deep" } }));
    expect(deep.reasoning).toEqual({ enabled: true });
    const minimal = JSON.parse(buildUniversalBody({ ctx: {} as never, query, compatibilityMode: "minimal", reasoning: { param: "openrouter_reasoning", level: "deep" } }));
    expect(minimal.reasoning).toBeUndefined();
  });
});
