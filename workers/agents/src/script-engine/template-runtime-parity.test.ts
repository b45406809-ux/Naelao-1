// MS-51: the template runtime declaration, the Marketplace listing and the allocation meter must share one size table and one rate.
import { describe, expect, it } from "vitest";
import { TEMPLATE_RUNTIME_SIZE_PROFILES } from "@naelao/agent-sdk";
import { admitTemplateRuntimeSize, executionProfileCreditsPerHour, minimumPlanForExecutionProfile, getExecutionLimits } from "@naelao/entitlements";
import { DYNAMIC_PROFILES, assertDynamicPlan, dynamicCreditsPerHour } from "./dynamic-containers.js";

describe("template runtime size profiles", () => {
  it("SDK size names equal the Dynamic profiles, and the meter rate is the shared entitlement rate", () => {
    expect([...TEMPLATE_RUNTIME_SIZE_PROFILES]).toEqual(Object.keys(DYNAMIC_PROFILES));
    for (const profile of TEMPLATE_RUNTIME_SIZE_PROFILES) expect(dynamicCreditsPerHour(profile)).toBe(executionProfileCreditsPerHour(profile));
  });
  it("the plan floor agrees with allocation admission for every plan and size", () => {
    for (const plan of ["free", "growth", "business", "enterprise"]) for (const profile of TEMPLATE_RUNTIME_SIZE_PROFILES) {
      let allocationAllows = true;
      try { assertDynamicPlan(profile, plan); } catch { allocationAllows = false; }
      expect(admitTemplateRuntimeSize({ plan, sizeProfile: profile, imageMinimumProfile: "lite" }).ok).toBe(allocationAllows);
    }
    expect(getExecutionLimits(minimumPlanForExecutionProfile("standard-3")).maxProfile).toBe("standard-3");
  });
  it("rates rise with size and a size below the image minimum is refused regardless of plan", () => {
    const rates = TEMPLATE_RUNTIME_SIZE_PROFILES.map(executionProfileCreditsPerHour);
    expect([...rates].sort((a, b) => a - b)).toEqual(rates);
    expect(admitTemplateRuntimeSize({ plan: "enterprise", sizeProfile: "lite", imageMinimumProfile: "standard-2" })).toMatchObject({ ok: false, reason: "size_below_image_minimum" });
    expect(admitTemplateRuntimeSize({ plan: "free", imageMinimumProfile: "standard-2" })).toMatchObject({ ok: false, reason: "plan_required", sizeProfile: "standard-2", minimumPlan: "growth" });
  });
});
