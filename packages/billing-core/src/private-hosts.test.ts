import { evaluatePlanModelAccess } from "./openrouter-plan-catalog.js";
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

describe("any model where credit limits are on", () => {
  const dear = { inUsdPer1M: 20, outUsdPer1M: 100 };
  it("opens every priced model to paid plans only, and keeps the ceilings elsewhere", () => {
    for (const plan of ["growth", "business"]) {
      expect(evaluatePlanModelAccess(plan, "openrouter/vendor/dear", dear, { creditLimitsOn: true }).allowed).toBe(true);
      expect(evaluatePlanModelAccess(plan, "openrouter/vendor/dear", dear).allowed).toBe(false);
      expect(evaluatePlanModelAccess(plan, "openrouter/vendor/dear", null, { creditLimitsOn: true }).allowed).toBe(false);
    }
    expect(evaluatePlanModelAccess("free", "openrouter/vendor/dear", dear, { creditLimitsOn: true }).allowed).toBe(false);
  });
});
