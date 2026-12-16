import { describe, expect, it } from "vitest";
import { GLM_5_3_FLASH_MODEL, planModelCatalog } from "./openrouter-plan-catalog.js";
import { isPlatformPaidModel, planAllowsPlatformExtraModels, platformModelPricing, resolveOpenRouterPayer, OPENROUTER_PLAN_FALLBACK_RATE_CARD,
  resolveDeferredOpenRouterPrice } from "./openrouter-payer.js";
import { chargeMicrosFromProviderCost } from "./rate-card.js";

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

describe("deferred OpenRouter pricing", () => {
  const missingSince = Date.parse("2026-12-01T00:00:00.000Z");
  const maxChargeMicros = 20_000_000;

  it("keeps missing usage pending until 24 hours, then uses the versioned list-plus-headroom rates", () => {
    expect(resolveDeferredOpenRouterPrice({ inputTokens: 100, outputTokens: 10, inputUsdPerToken: 0.0000001,
      outputUsdPerToken: 0.000001, missingSince, now: missingSince + 24 * 60 * 60_000 - 1, maxChargeMicros }))
      .toEqual({ state: "pending" });
    expect(resolveDeferredOpenRouterPrice({ inputTokens: 100, outputTokens: 10, inputUsdPerToken: 0.0000001,
      outputUsdPerToken: 0.000001, missingSince, now: missingSince + 24 * 60 * 60_000, maxChargeMicros }))
      .toEqual({ state: "settle", chargeMicros: 20, priceStatus: "estimated", capped: false });
  });

  it("applies the 1.15 platform margin once to reported usage.cost and never leaves platform usage at zero", () => {
    // OpenRouter usage.cost already reports the final routed provider charge, including its fee.
    expect(resolveDeferredOpenRouterPrice({ usageCostUsd: 0.005, inputTokens: 100, outputTokens: 10,
      missingSince, now: missingSince + 1000, maxChargeMicros }))
      .toEqual({ state: "settle", chargeMicros: 5_750, providerCostMicros: 5_000, priceStatus: "priced", capped: false });
    expect(resolveDeferredOpenRouterPrice({ usageCostUsd: 0, inputTokens: 1, outputTokens: 0,
      missingSince, now: missingSince, maxChargeMicros })).toMatchObject({ state: "settle", chargeMicros: 0, priceStatus: "priced" });
  });

  it("T0 (D10.8.2): a zero-priced call settles to 0 micros; no Math.max(1, ...) floor on the settle path", () => {
    // Zero provider cost on a priced receipt must stay zero (no one-micro floor).
    expect(resolveDeferredOpenRouterPrice({ usageCostUsd: 0, inputTokens: 5, outputTokens: 5,
      missingSince, now: missingSince, maxChargeMicros })).toEqual({ state: "settle", chargeMicros: 0, providerCostMicros: 0, priceStatus: "priced", capped: false });
    // Zero list price after the deadline also settles to 0 micros, estimated.
    expect(resolveDeferredOpenRouterPrice({ inputTokens: 5, outputTokens: 5, inputUsdPerToken: 0, outputUsdPerToken: 0,
      missingSince, now: missingSince + 24 * 60 * 60_000, maxChargeMicros })).toEqual({ state: "settle", chargeMicros: 0, priceStatus: "estimated", capped: false });
  });

  it("caps anomalous provider cost at the reservation and marks the settlement estimated", () => {
    expect(resolveDeferredOpenRouterPrice({ usageCostUsd: 999, inputTokens: 10, outputTokens: 0,
      missingSince, now: missingSince, maxChargeMicros: 15_000 }))
      .toEqual({ state: "settle", chargeMicros: 15_000, providerCostMicros: 999_000_000, priceStatus: "estimated", capped: true });
  });

  it("replays 500 provider usage receipts against the shared margin conversion", () => {
    const fixtures = Array.from({ length: 500 }, (_, index) => ({ usageCostUsd: (index + 1) / 10_000_000 }));
    const results = fixtures.map(({ usageCostUsd }) => resolveDeferredOpenRouterPrice({ usageCostUsd, inputTokens: 10,
      outputTokens: 2, missingSince, now: missingSince, maxChargeMicros }));
    expect(results).toHaveLength(500);
    for (let index = 0; index < results.length; index++) {
      expect(results[index]).toMatchObject({ state: "settle", priceStatus: "priced", capped: false,
        providerCostMicros: Math.ceil(fixtures[index]!.usageCostUsd * 1_000_000 - 1e-9),
        chargeMicros: chargeMicrosFromProviderCost(fixtures[index]!.usageCostUsd) });
    }
  });

  it("refuses a zero reservation cap or missing list rates after the deadline", () => {
    expect(resolveDeferredOpenRouterPrice({ inputTokens: 1, outputTokens: 0, missingSince, now: missingSince, maxChargeMicros: 0 }))
      .toEqual({ state: "review", reason: "reservation_cap_unavailable" });
    expect(resolveDeferredOpenRouterPrice({ inputTokens: 1, outputTokens: 0, missingSince,
      now: missingSince + 24 * 60 * 60_000, maxChargeMicros }))
      .toEqual({ state: "review", reason: "list_price_unavailable" });
  });
});
