import { describe, expect, it } from "vitest";
import {
  byokKeyFieldForModel,
  byokProviderForModel,
  authorizedFailoversForModel,
  canAuthenticateLlm,
  compatGatewayHeaders,
  compatGatewayUrl,
  compatProviderModelId,
  isCompatProviderModel,
  isOpenRouterModel,
  type GatewayOpts,
} from "./ai-client";

const gateway: GatewayOpts = { accountId: "account", gatewayId: "gateway", openRouterApiKey: "or-secret", aigToken: "gateway-secret" };

describe("OpenRouter BYOK routing", () => {
  it("maps the model prefix to the Space-owned key without rewriting provider model ids", () => {
    expect(byokKeyFieldForModel("openrouter/vendor/model-id")).toBe("openRouterApiKey");
    expect(byokProviderForModel("openrouter/vendor/model-id")).toBe("openrouter");
    expect(isCompatProviderModel("openrouter/vendor/model-id")).toBe(true);
    expect(isOpenRouterModel("openrouter/vendor/model-id")).toBe(true);
    expect(compatProviderModelId("openrouter/vendor/model-id")).toBe("openrouter/vendor/model-id");
  });

  it("requires the OpenRouter credential and uses the existing compat gateway auth boundary", () => {
    expect(canAuthenticateLlm({ accountId: "account", gatewayId: "gateway", cfApiToken: "cf-token" }, "", "openrouter/vendor/model-id")).toBe(false);
    expect(canAuthenticateLlm(gateway, "", "openrouter/vendor/model-id")).toBe(true);
    expect(compatGatewayUrl(gateway)).toBe("https://gateway.ai.cloudflare.com/v1/account/gateway/compat/chat/completions");
    expect(compatGatewayHeaders(gateway, "openrouter/vendor/model-id")).toEqual({
      "content-type": "application/json",
      authorization: "Bearer or-secret",
      "cf-aig-authorization": "Bearer gateway-secret",
      "cf-aig-no-wholesale": "true",
    });
  });

  it("never applies a platform-paid cross-provider failover to an owner BYOK model", () => {
    const chain = [{ model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast", apiKey: "platform-key" }];
    expect(authorizedFailoversForModel("openrouter/vendor/model", chain)).toEqual([]);
    expect(authorizedFailoversForModel("@cf/meta/llama-3.3-70b-instruct-fp8-fast", chain)).toEqual(chain);
  });
});

describe("OpenRouter cheapest-provider routing in the request body", () => {
  it("merges provider routing only when supplied", async () => {
    const { buildUniversalBody } = await import("./ai-client.js");
    const base = { apiKey: "", gatewayOpts: { accountId: "a", gatewayId: "g" }, ctx: {} as never,
      query: { model: "z-ai/glm-5.3-flash", max_tokens: 10, system: "s", messages: [{ role: "user", content: "hi" }] } };
    expect(JSON.parse(buildUniversalBody(base)).provider).toBeUndefined();
    const routed = JSON.parse(buildUniversalBody({ ...base, providerRouting: { provider: { sort: "price", require_parameters: true } } }));
    expect(routed.provider).toEqual({ sort: "price", require_parameters: true });
    expect(routed.model).toBe("z-ai/glm-5.3-flash");
  });
});
