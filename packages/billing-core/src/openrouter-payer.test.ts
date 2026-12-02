import { describe, expect, it } from "vitest";
import { GLM_5_3_FLASH_MODEL, planModelCatalog } from "./openrouter-plan-catalog.js";
import { isPlatformPaidModel, planAllowsPlatformExtraModels, platformModelPricing, resolveOpenRouterPayer, OPENROUTER_PLAN_FALLBACK_RATE_CARD } from "./openrouter-payer.js";

const base = { useOwnKey: false, hasByokKey: false, platformKeyConfigured: true };

describe("resolveOpenRouterPayer", () => {
  it("plan model -> platform payer with no BYOK key", () => {
    expect(resolveOpenRouterPayer({ ...base, plan: "free", model: GLM_5_3_FLASH_MODEL })).toEqual({ ok: true, payer: "platform", reason: "plan_model_platform" });
  });
  it("free default stays platform-paid on every higher plan", () => {
    for (const plan of ["growth", "business", "enterprise", "pro"]) {
      expect(isPlatformPaidModel(plan, GLM_5_3_FLASH_MODEL)).toBe(true);
    }
  });
  it("a higher plan's model is not platform-paid on a lower plan", () => {
    const enterpriseOnly = planModelCatalog("enterprise").map((m) => m.model).find((m) => !isPlatformPaidModel("free", m))!;
    expect(isPlatformPaidModel("free", enterpriseOnly)).toBe(false);
    expect(resolveOpenRouterPayer({ ...base, plan: "free", model: enterpriseOnly })).toMatchObject({ ok: false, error_code: "byok_key_required" });
  });
  it("outside the plan's models requires BYOK, and uses it when present", () => {
    const outside = "openrouter/some-lab/not-in-any-plan";
    expect(resolveOpenRouterPayer({ ...base, plan: "enterprise", model: outside })).toMatchObject({ ok: false, error_code: "byok_key_required" });
    expect(resolveOpenRouterPayer({ ...base, plan: "enterprise", model: outside, hasByokKey: true })).toEqual({ ok: true, payer: "byok", reason: "byok_outside_plan" });
  });
  it("toggle ON with a key forces BYOK even for plan models", () => {
    expect(resolveOpenRouterPayer({ ...base, plan: "free", model: GLM_5_3_FLASH_MODEL, useOwnKey: true, hasByokKey: true })).toEqual({ ok: true, payer: "byok", reason: "toggle_byok" });
  });
  it("toggle ON without a key prompts for one and never falls back to the platform key", () => {
    expect(resolveOpenRouterPayer({ ...base, plan: "free", model: GLM_5_3_FLASH_MODEL, useOwnKey: true })).toMatchObject({ ok: false, error_code: "byok_toggle_requires_key" });
  });
  it("missing platform key: BYOK when available, otherwise a clear refusal", () => {
    const input = { ...base, plan: "free", model: GLM_5_3_FLASH_MODEL, platformKeyConfigured: false };
    expect(resolveOpenRouterPayer({ ...input, hasByokKey: true })).toMatchObject({ ok: true, payer: "byok" });
    expect(resolveOpenRouterPayer(input)).toMatchObject({ ok: false, error_code: "platform_key_unavailable" });
  });
  it("non-OpenRouter ids are never platform-paid", () => {
    expect(isPlatformPaidModel("enterprise", "@cf/meta/llama-3.3-70b-instruct-fp8-fast")).toBe(false);
  });
});

describe("platformModelPricing", () => {
  it("falls back to list price plus headroom, never the cheapest 4-bit floor, with a versioned rate card", () => {
    const pricing = platformModelPricing(GLM_5_3_FLASH_MODEL)!;
    const entry = planModelCatalog("free").find((m) => m.model === GLM_5_3_FLASH_MODEL)!;
    expect(pricing.inputUsdPerToken).toBeCloseTo(entry.listInUsdPer1M * 1.1 / 1e6, 12);
    expect(pricing.outputUsdPerToken).toBeCloseTo(entry.listOutUsdPer1M * 1.1 / 1e6, 12);
    // The endpoint routing actually used on staging (~$0.1125/$0.375 per 1M) is covered.
    expect(pricing.inputUsdPerToken * 1e6).toBeGreaterThanOrEqual(0.1125);
    expect(pricing.outputUsdPerToken * 1e6).toBeGreaterThanOrEqual(0.37);
    expect(pricing.rateCardVersion).toBe(OPENROUTER_PLAN_FALLBACK_RATE_CARD);
    expect(platformModelPricing("openrouter/x/y")).toBeUndefined();
  });
  it("every curated model has price and a context window the planner accepts (>=200k)", () => {
    for (const plan of ["free", "growth", "business", "enterprise"]) for (const m of planModelCatalog(plan)) {
      expect(platformModelPricing(m.model)!.contextLength, m.model).toBeGreaterThanOrEqual(200_000);
    }
  });

  it("runs a paid plan's extra models on the platform key when the Space has no key (free plans still need one)", () => {
    const outside = "openrouter/thinkingmachines/inkling-2-mini";
    for (const plan of ["growth", "business", "enterprise"]) {
      expect(planAllowsPlatformExtraModels(plan)).toBe(true);
      expect(resolveOpenRouterPayer({ ...base, plan, model: outside, extraModelAllowed: true }))
        .toMatchObject({ ok: true, payer: "platform", reason: "plan_extra_model_platform" });
      expect(resolveOpenRouterPayer({ ...base, plan, model: outside, extraModelAllowed: true, hasByokKey: true }))
        .toMatchObject({ ok: true, payer: "byok", reason: "byok_outside_plan" });
    }
    expect(planAllowsPlatformExtraModels("free")).toBe(false);
    expect(resolveOpenRouterPayer({ ...base, plan: "free", model: outside, extraModelAllowed: false }))
      .toMatchObject({ ok: false, error_code: "byok_key_required" });
    expect(resolveOpenRouterPayer({ ...base, plan: "enterprise", model: outside, extraModelAllowed: true, useOwnKey: true }))
      .toMatchObject({ ok: false, error_code: "byok_toggle_requires_key" });
  });
});
