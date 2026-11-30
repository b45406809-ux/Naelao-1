import { describe, expect, it } from "vitest";
import {
  CATALOG_PLANS, DEFAULT_STT_MODEL, STT_ALL_MODEL_IDS, STT_PLAN_MODEL_IDS, estimateSttCostUsd, isKnownSttModel, isSttModelAllowedForPlan,
  planSttCatalog, resolveSttModel, resolveSttPayer, sttCostToCredits, sttFormatForContentType, sttCatalogRow,
} from "./index.js";

describe("STT catalog", () => {
  it("is the verified 2026-11-30 OpenRouter list with unique ids and sane prices", () => {
    expect(STT_ALL_MODEL_IDS).toHaveLength(30);
    expect(new Set(STT_ALL_MODEL_IDS).size).toBe(30);
    for (const id of STT_ALL_MODEL_IDS) {
      const row = sttCatalogRow(id)!;
      expect(row.usdPerSecond).toBeGreaterThan(0);
      expect(row.label.length).toBeGreaterThan(2);
    }
    expect(sttCatalogRow("x-ai/grok-stt-2.0")).toMatchObject({ billing: "second", floorProvider: "xAI" });
    expect(sttCatalogRow("x-ai/grok-stt-2.0")!.usdPerSecond * 3600).toBeCloseTo(0.1, 3);
  });
  it("defaults to Whisper Turbo, keeps Qwen3 selectable, and grows model access by plan", () => {
    expect(DEFAULT_STT_MODEL).toBe("openai/whisper-large-v3-turbo");
    expect(DEFAULT_STT_MODEL).not.toBe("x-ai/grok-stt-2.0");
    CATALOG_PLANS.forEach((plan, index) => {
      expect(STT_PLAN_MODEL_IDS[plan]).toContain(DEFAULT_STT_MODEL);
      expect(planSttCatalog(plan).filter((model) => model.isDefault).map((model) => model.id)).toEqual([DEFAULT_STT_MODEL]);
      for (const id of STT_PLAN_MODEL_IDS[plan]) expect(isKnownSttModel(id)).toBe(true);
      if (index > 0) for (const id of STT_PLAN_MODEL_IDS[CATALOG_PLANS[index - 1]!]) expect(STT_PLAN_MODEL_IDS[plan]).toContain(id);
    });
    expect(STT_PLAN_MODEL_IDS.free.length).toBeLessThan(STT_PLAN_MODEL_IDS.growth.length);
    expect(STT_PLAN_MODEL_IDS.free).toContain("qwen/qwen3-asr-0.6b");
    expect(STT_PLAN_MODEL_IDS.growth).toContain("qwen/qwen3-asr-1.7b");
    expect(STT_PLAN_MODEL_IDS.enterprise).not.toContain("microsoft/mai-transcribe-2");
    expect(isSttModelAllowedForPlan("pro", "assemblyai/universal-3-6-pro")).toBe(false);
    expect(isSttModelAllowedForPlan("business", "assemblyai/universal-3-6-pro")).toBe(true);
  });
});

describe("resolveSttModel (template activation and mic fallback)", () => {
  it("keeps an allowed model and falls back to the plan default with a reason otherwise", () => {
    expect(resolveSttModel({ plan: "free", requested: "openai/whisper-large-v3-turbo" })).toEqual({ model: "openai/whisper-large-v3-turbo", source: "requested" });
    expect(resolveSttModel({ plan: "free", requested: "qwen/qwen3-asr-0.6b" })).toEqual({ model: "qwen/qwen3-asr-0.6b", source: "requested" });
    expect(resolveSttModel({ plan: "growth", requested: "qwen/qwen3-asr-1.7b" })).toEqual({ model: "qwen/qwen3-asr-1.7b", source: "requested" });
    expect(resolveSttModel({ plan: "free", requested: "deepgram/nova-3" })).toEqual({ model: DEFAULT_STT_MODEL, source: "plan_default", fellBackFrom: "deepgram/nova-3", reason: "not_in_plan" });
    expect(resolveSttModel({ plan: "business", requested: "not/a-model" })).toMatchObject({ model: DEFAULT_STT_MODEL, reason: "unknown_model" });
    expect(resolveSttModel({ plan: "free", requested: null })).toEqual({ model: DEFAULT_STT_MODEL, source: "plan_default" });
    expect(resolveSttModel({ plan: "free", requested: "deepgram/nova-3", byokAllowsAnyModel: true }).model).toBe("deepgram/nova-3");
  });
});

describe("resolveSttPayer (same table as chat, STT plan list)", () => {
  const base = { plan: "free", useOwnKey: false, hasByokKey: false, platformKeyConfigured: true };
  it("plan model uses the platform key", () => {
    expect(resolveSttPayer({ ...base, model: DEFAULT_STT_MODEL })).toEqual({ ok: true, payer: "platform", reason: "plan_model_platform" });
  });
  it("a model outside the plan needs BYOK and uses it when present", () => {
    expect(resolveSttPayer({ ...base, model: "deepgram/nova-3" })).toMatchObject({ ok: false, error_code: "byok_key_required" });
    expect(resolveSttPayer({ ...base, model: "deepgram/nova-3", hasByokKey: true })).toEqual({ ok: true, payer: "byok", reason: "byok_outside_plan" });
  });
  it("toggle honoured: BYOK forced for plan models, error without a key, never the platform key", () => {
    expect(resolveSttPayer({ ...base, model: DEFAULT_STT_MODEL, useOwnKey: true, hasByokKey: true })).toEqual({ ok: true, payer: "byok", reason: "toggle_byok" });
    expect(resolveSttPayer({ ...base, model: DEFAULT_STT_MODEL, useOwnKey: true })).toMatchObject({ ok: false, error_code: "byok_toggle_requires_key" });
  });
  it("no platform key: falls to BYOK or reports platform_key_unavailable", () => {
    expect(resolveSttPayer({ ...base, model: DEFAULT_STT_MODEL, platformKeyConfigured: false })).toMatchObject({ ok: false, error_code: "platform_key_unavailable" });
    expect(resolveSttPayer({ ...base, model: DEFAULT_STT_MODEL, platformKeyConfigured: false, hasByokKey: true })).toMatchObject({ ok: true, payer: "byok" });
  });
});

describe("pricing and formats", () => {
  it("estimates cost per second and converts to credits (115 per USD, minimum 1)", () => {
    expect(estimateSttCostUsd(DEFAULT_STT_MODEL, 3600)).toBeCloseTo(0.012, 3);
    expect(sttCostToCredits(0.1)).toBe(12);
    expect(sttCostToCredits(0.0000001)).toBe(1);
    expect(sttCostToCredits(0)).toBe(0);
  });
  it("maps browser MediaRecorder types (with codec parameters) to OpenRouter formats", () => {
    expect(sttFormatForContentType("audio/webm;codecs=opus")).toBe("webm");
    expect(sttFormatForContentType("audio/ogg; codecs=opus")).toBe("ogg");
    expect(sttFormatForContentType("audio/mp4")).toBe("m4a");
    expect(sttFormatForContentType("audio/wav")).toBe("wav");
    expect(sttFormatForContentType("text/plain")).toBeNull();
  });
});
