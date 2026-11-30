import { describe, expect, it } from "vitest";
import { CATALOG_PLANS, planModelCatalog, isPlatformPaidModel, platformModelPricing } from "@naelao/billing-core";
import { platformCandidateForModel } from "./openrouter-model-catalog.js";
import { inheritPlatformPayerEvidence } from "./openrouter-child-payer.js";

const flash = "openrouter/z-ai/glm-5.3-flash";
const parent = platformCandidateForModel(flash, "free", platformModelPricing(flash))!;

describe("child payer inheritance", () => {
  it("a child of a platform-paid parent uses the platform payer, with no BYOK key involved", () => {
    expect(inheritPlatformPayerEvidence(parent, flash, true)).toBe(parent);
    expect(parent.payer).toBe("platform");
  });

  it("re-resolves in-plan child models under the parent's plan, but never escalates outside it", () => {
    const all = CATALOG_PLANS.flatMap(plan => planModelCatalog(plan).map(m => m.model));
    const outside = all.find(model => !isPlatformPaidModel("free", model));
    expect(outside).toBeDefined();
    expect(inheritPlatformPayerEvidence(parent, outside!, true)).toBeUndefined();
    const enterprise = platformCandidateForModel(flash, "enterprise", platformModelPricing(flash))!;
    const child = inheritPlatformPayerEvidence(enterprise, outside!, true);
    expect(child?.payer).toBe("platform");
    expect(child?.model).toBe(outside);
    expect(inheritPlatformPayerEvidence(enterprise, "openrouter/not/in-any-plan", true)).toBeUndefined();
  });

  it("does nothing for BYOK/absent parents or when the platform key is not configured", () => {
    expect(inheritPlatformPayerEvidence(undefined, flash, true)).toBeUndefined();
    expect(inheritPlatformPayerEvidence({ ...parent, payer: "byok" }, flash, true)).toBeUndefined();
    expect(inheritPlatformPayerEvidence(parent, flash, false)).toBeUndefined();
  });
});
