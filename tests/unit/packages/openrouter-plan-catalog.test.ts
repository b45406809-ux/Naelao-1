import { describe, it, expect } from "vitest";
import {
  CATALOG_PLANS, GLM_5_3_FLASH_MODEL, OPENROUTER_CHEAPEST_PROVIDER_ROUTING, PLAN_CATALOG_SNAPSHOT,
  blendedUsdPer1M, defaultModelForPlan, evaluatePlanModelAccess, isInPlanCatalog, normalizeCatalogPlan,
  openRouterProviderRouting, planModelCatalog, validatePlanCatalog,
} from "../../../packages/billing-core/src/index";

describe("plan model catalog shape", () => {
  it("lists exactly ten distinct, fully priced models per plan", () => {
    expect(() => validatePlanCatalog()).not.toThrow();
    for (const plan of CATALOG_PLANS) {
      const list = planModelCatalog(plan);
      expect(list).toHaveLength(10);
      for (const m of list) {
        expect(m.model).toBe(`openrouter/${m.id}`);
        expect(m.label.length).toBeGreaterThan(0);
        expect(m.bestFor.length).toBeGreaterThan(0);
        for (const v of [m.listInUsdPer1M, m.listOutUsdPer1M, m.floorInUsdPer1M, m.floorOutUsdPer1M]) expect(v).toBeGreaterThan(0);
        expect(m.floorProvider.length).toBeGreaterThan(0);
        expect(m.contextLength).toBeGreaterThanOrEqual(128_000);
      }
      expect(list.filter((m) => m.isDefault)).toHaveLength(1);
    }
    expect(PLAN_CATALOG_SNAPSHOT).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe("default model per plan", () => {
  it("free defaults to GLM 5.3 Flash", () => {
    expect(GLM_5_3_FLASH_MODEL).toBe("openrouter/z-ai/glm-5.3-flash");
    expect(defaultModelForPlan("free")).toBe(GLM_5_3_FLASH_MODEL);
    expect(isInPlanCatalog("free", GLM_5_3_FLASH_MODEL)).toBe(true);
  });
  it("paid plans default to the cheapest of their ten (floor price blend)", () => {
    for (const plan of ["growth", "business", "enterprise"] as const) {
      const list = planModelCatalog(plan);
      const cheapest = [...list].sort((a, b) => blendedUsdPer1M(a.floorInUsdPer1M, a.floorOutUsdPer1M) - blendedUsdPer1M(b.floorInUsdPer1M, b.floorOutUsdPer1M))[0]!;
      expect(defaultModelForPlan(plan)).toBe(cheapest.model);
    }
  });
  it("unknown plans fall back to free; legacy names map to growth", () => {
    expect(normalizeCatalogPlan("mystery")).toBe("free");
    expect(normalizeCatalogPlan(null)).toBe("free");
    expect(normalizeCatalogPlan("pro")).toBe("growth");
  });
});

describe("cheapest-provider routing", () => {
  it("sorts by price and requires parameter support for catalog models only", () => {
    expect(OPENROUTER_CHEAPEST_PROVIDER_ROUTING.provider).toEqual({ sort: "price", require_parameters: true, quantizations: ["fp8", "fp16", "bf16", "unknown"], preferred_min_throughput: { p90: 50 }, preferred_max_latency: { p90: 3 } });
    expect(openRouterProviderRouting(GLM_5_3_FLASH_MODEL)).toEqual({ provider: { sort: "price", require_parameters: true, quantizations: ["fp8", "fp16", "bf16", "unknown"], preferred_min_throughput: { p90: 50 }, preferred_max_latency: { p90: 3 } } });
    expect(openRouterProviderRouting("@cf/meta/llama-3.3-70b-instruct-fp8-fast")).toBeUndefined();
    expect(openRouterProviderRouting("openrouter/someone/not-in-catalog")).toBeUndefined();
  });
});

describe("plan access policy", () => {
  it("always allows the plan's ten", () => {
    expect(evaluatePlanModelAccess("free", GLM_5_3_FLASH_MODEL)).toMatchObject({ allowed: true, reason: "in_plan_catalog" });
  });
  it("free cannot go outside its ten and is told to upgrade", () => {
    const r = evaluatePlanModelAccess("free", "openrouter/x/y", { inUsdPer1M: 0.01, outUsdPer1M: 0.01 });
    expect(r).toMatchObject({ allowed: false, reason: "plan_does_not_include_extra_models", upgradeTo: "growth" });
  });
  it("paid plans allow extra models up to their price ceiling and fail closed on unknown price", () => {
    expect(evaluatePlanModelAccess("growth", "openrouter/x/y", { inUsdPer1M: 1, outUsdPer1M: 1 }).allowed).toBe(true);
    expect(evaluatePlanModelAccess("growth", "openrouter/x/y", { inUsdPer1M: 5, outUsdPer1M: 25 })).toMatchObject({ allowed: false, reason: "above_plan_price_cap", upgradeTo: "business" });
    expect(evaluatePlanModelAccess("growth", "openrouter/x/y", null)).toMatchObject({ allowed: false, reason: "price_unknown" });
    expect(evaluatePlanModelAccess("enterprise", "openrouter/x/y", { inUsdPer1M: 50, outUsdPer1M: 250 }).allowed).toBe(true);
  });
});
