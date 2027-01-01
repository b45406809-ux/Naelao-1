import { describe, expect, it } from "vitest";
import { OPENROUTER_MODELS_WITHOUT_PRIVATE_HOST, openRouterProviderRouting, withPrivateHosts } from "./openrouter-plan-catalog.js";

describe("private-host routing", () => {
  it("adds zero retention and no training, keeping the price routing", () => {
    const routed = openRouterProviderRouting("openrouter/z-ai/glm-5.3-flash")!;
    expect(withPrivateHosts({ model: "z-ai/glm-5.3-flash", ...routed }).provider).toMatchObject({ sort: "price", data_collection: "deny", zdr: true });
    expect(withPrivateHosts({ model: "anything/unlisted", input: "x" })).toEqual({ model: "anything/unlisted", input: "x", provider: { data_collection: "deny", zdr: true } });
  });
  it("leaves the models with no such host as they were, with or without the Naelao prefix", () => {
    for (const id of OPENROUTER_MODELS_WITHOUT_PRIVATE_HOST) {
      expect(withPrivateHosts({ model: id })).toEqual({ model: id });
      expect(withPrivateHosts({ model: `openrouter/${id}` })).toEqual({ model: `openrouter/${id}` });
    }
  });
});
