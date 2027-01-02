import { describe, it, expect, vi, afterEach } from "vitest";
import { mintInternalToken } from "@naelao/http";
import { GLM_5_3_FLASH_MODEL, OPENROUTER_PLAN_FALLBACK_RATE_CARD, planModelCatalog, platformModelPricing, chargeMicrosFromProviderCost } from "@naelao/billing-core";
import { validateDynamicOpenRouterPlannerModel, implicitSpaceDefaultModel } from "../../workers/agents/src/index.js";
import { NaelaoAgentDO } from "../../workers/agents/src/do/NaelaoAgentDO.js";
import { createDOSqlStorage } from "./helpers/sqlite-do-shim.js";

// OpenRouter payer selection and metering (owner decision 2026-11-30, option A + toggle).
// Admission (agents index): plan model -> platform, outside the plan -> BYOK required, BYOK toggle
// on -> BYOK. Metering (Agent DO): platform runs reserve and settle against the org plan quota at
// the snapshot price; BYOK runs hold nothing and leave a ledger-only, not_billable row.

const SECRET = "test-platform-secret";
const TENANT = "tenant1";
const SPACE = "space1";
const OUTSIDE = "openrouter/some-lab/outside-any-plan";

function makeEnv(opts: { plan?: string; useOwnKey?: boolean; byokKey?: string; platformKey?: string; selectedModel?: string }) {
  const calls: string[] = [];
  const config = JSON.stringify({ productConfig: { modelConfig: { model: opts.selectedModel ?? GLM_5_3_FLASH_MODEL, ...(opts.useOwnKey ? { useOwnOpenRouterKey: true } : {}) } } });
  const env = {
    PLATFORM_SECRET: SECRET,
    ...(opts.platformKey ? { OPENROUTER_API_KEY: opts.platformKey } : {}),
    PLATFORM_DB: { prepare: (sql: string) => ({ bind: () => ({
      first: async () => sql.includes("FROM orgs") ? { plan_tier: opts.plan ?? "free" } : { config_json: config },
    }) }) },
    CREDENTIALS_WORKER: { fetch: async (req: Request) => {
      const url = new URL(req.url);
      calls.push(`${req.method} ${url.pathname}`);
      if (req.method === "GET" && url.pathname.endsWith("/credentials")) {
        return Response.json({ credentials: opts.byokKey ? [{ id: "c1", name: "llm_byok_openrouter::k1", description: "OpenRouter key" }] : [] });
      }
      if (url.pathname.endsWith("/plaintext")) return Response.json({ value: opts.byokKey });
      return new Response("nf", { status: 404 });
    } },
  };
  return { env: env as never, calls };
}

afterEach(() => { vi.unstubAllGlobals(); });

describe("admission: payer selection", () => {
  it("plan model -> platform payer from the snapshot, with no vault read", async () => {
    const { env, calls } = makeEnv({ platformKey: "or-platform" });
    const evidence = await validateDynamicOpenRouterPlannerModel(env, TENANT, SPACE, GLM_5_3_FLASH_MODEL);
    expect(planModelCatalog("free").some((m) => m.model === GLM_5_3_FLASH_MODEL)).toBe(true);
    expect(evidence).toMatchObject({ model: GLM_5_3_FLASH_MODEL, payer: "platform", payerPlan: "free" });
    // Never the cheapest (4-bit) floor: routing does not use those endpoints.
    expect(evidence!.promptPriceUsdPerToken).toBeCloseTo(platformModelPricing(GLM_5_3_FLASH_MODEL)!.inputUsdPerToken, 12);
    expect(calls).toEqual([]);
  });

  it("model outside the plan's models requires BYOK when the Space has no key", async () => {
    // Free has no platform-paid extra models (paid plans may run extras on the platform key).
    const { env } = makeEnv({ plan: "free", platformKey: "or-platform" });
    await expect(validateDynamicOpenRouterPlannerModel(env, TENANT, SPACE, OUTSIDE)).rejects.toThrow("own_key_plan_required");
  });

  it("Free never uses a saved key, even with the setting on", async () => {
    const { env, calls } = makeEnv({ useOwnKey: true, byokKey: "or-space-key", platformKey: "or-platform" });
    await expect(validateDynamicOpenRouterPlannerModel(env, TENANT, SPACE, GLM_5_3_FLASH_MODEL)).rejects.toThrow("own_key_plan_required");
    expect(calls).toEqual([]);
  });

  it("toggle ON with no Space key refuses and never falls back to the platform key", async () => {
    const { env } = makeEnv({ plan: "pro", useOwnKey: true, platformKey: "or-platform" });
    await expect(validateDynamicOpenRouterPlannerModel(env, TENANT, SPACE, GLM_5_3_FLASH_MODEL)).rejects.toThrow("byok_toggle_requires_key");
  });

  it("toggle ON with a Space key routes a plan model through BYOK, not the platform", async () => {
    const { env, calls } = makeEnv({ plan: "pro", useOwnKey: true, byokKey: "or-space-key", platformKey: "or-platform" });
    const catalog = { data: [{ id: "z-ai/glm-5.3-flash", name: "GLM", context_length: 1_000_000, pricing: { prompt: "0.0000001", completion: "0.0000003" },
      architecture: { input_modalities: ["text"], output_modalities: ["text"] }, supported_parameters: ["tools"] }] };
    const seen: string[] = [];
    vi.stubGlobal("fetch", async (input: string) => {
      seen.push(String(input));
      return String(input).endsWith("/auth/key") ? Response.json({ data: { label: "k" } }) : Response.json(catalog);
    });
    const evidence = await validateDynamicOpenRouterPlannerModel(env, TENANT, SPACE, GLM_5_3_FLASH_MODEL);
    expect(evidence).toMatchObject({ model: GLM_5_3_FLASH_MODEL, payer: "byok" });
    expect(calls.some((c) => c.endsWith("/plaintext"))).toBe(true);
  });

  it("free-plan default works out of the box only when the platform key exists", () => {
    expect(implicitSpaceDefaultModel({ OPENROUTER_API_KEY: "k" })).toBe(GLM_5_3_FLASH_MODEL);
    // Workers AI models were removed (owner, 2026-12-01): GLM via OpenRouter is the only default.
    expect(implicitSpaceDefaultModel({})).toBe(GLM_5_3_FLASH_MODEL);
  });
});

// ── metering ───────────────────────────────────────────────────────────────────────────────
function makeDo(opts: { reserveStatus?: number } = {}) {
  const billing: Array<{ path: string; body: Record<string, unknown> }> = [];
  const values = new Map<string, unknown>();
  const BILLING_WORKER = { fetch: async (input: RequestInfo) => {
    const req = input as Request;
    const url = new URL(req.url);
    const body = req.method === "POST" ? await req.json() as Record<string, unknown> : {};
    billing.push({ path: url.pathname, body });
    if (url.pathname.endsWith("/reservations/reserve")) return opts.reserveStatus === 402 ? Response.json({ error_code: "quota_exceeded" }, { status: 402 }) : Response.json({ reserved: true }, { status: 201 });
    return Response.json({ recorded: true, settled: true }, { status: 201 });
  } } as unknown as Fetcher;
  const ctx = { storage: { sql: createDOSqlStorage(), getAlarm: async () => null, setAlarm: async () => {}, deleteAlarm: async () => {}, list: async () => new Map(),
    get: async (key: string) => values.get(key), put: async (key: string, value: unknown) => { values.set(key, value); } } };
  const env = { PLATFORM_SECRET: SECRET, OPENROUTER_API_KEY: "or-platform", BILLING_WORKER, SPACES_WORKER: { fetch: async () => Response.json({}) } };
  const dobj = new NaelaoAgentDO(ctx as never, env as never) as unknown as Record<string, (...a: unknown[]) => Promise<unknown>> & { openRouterPayerFor: (m: string, e?: unknown) => unknown };
  (dobj as unknown as { ensureInit: () => void }).ensureInit();
  return { dobj, billing };
}

const platformEvidence = (model = GLM_5_3_FLASH_MODEL, plan = "free") => ({ id: model.slice(11), model, name: "m", payer: "platform" as const, payerPlan: plan });

describe("DO: payer claim handling", () => {
  it("honours a platform claim only for a plan-catalog model with the platform key configured", () => {
    const { dobj } = makeDo();
    expect(dobj.openRouterPayerFor(GLM_5_3_FLASH_MODEL, platformEvidence())).toMatchObject({ payer: "platform" });
    expect(dobj.openRouterPayerFor(OUTSIDE, platformEvidence(OUTSIDE, "enterprise"))).toEqual({ payer: "byok" });
    expect(dobj.openRouterPayerFor(GLM_5_3_FLASH_MODEL, { ...platformEvidence(), model: "openrouter/other/x" })).toEqual({ payer: "byok" });
    expect(dobj.openRouterPayerFor(GLM_5_3_FLASH_MODEL, undefined)).toEqual({ payer: "byok" });
    expect(dobj.openRouterPayerFor("@cf/meta/llama-3.3-70b-instruct-fp8-fast")).toBeNull();
  });

  it("prices a platform run from the catalog snapshot, never a Space key", async () => {
    const { dobj } = makeDo();
    const pricing = await dobj.resolveDynamicModelPricing(GLM_5_3_FLASH_MODEL, undefined, platformEvidence()) as { inputUsdPerToken: number; rateCardVersion: string };
    expect(pricing.inputUsdPerToken).toBe(platformModelPricing(GLM_5_3_FLASH_MODEL)!.inputUsdPerToken);
    expect(pricing.rateCardVersion).toBe(OPENROUTER_PLAN_FALLBACK_RATE_CARD);
    await expect(dobj.resolveDynamicModelPricing(GLM_5_3_FLASH_MODEL, undefined)).rejects.toThrow(/own OpenRouter/);
  });
});

describe("DO: reservation and settlement", () => {
  const base = { spaceId: SPACE, tenantId: TENANT, projectId: undefined, userId: "u1", callerRole: "product_end_user", hasSpendCap: false, runId: "run-1", model: GLM_5_3_FLASH_MODEL };

  it("reserves plan quota before the call for a platform run and refuses when over cap", async () => {
    const ok = makeDo();
    const pricing = platformModelPricing(GLM_5_3_FLASH_MODEL)!;
    expect(await ok.dobj.reserveRunInferenceCost({ ...base, serializedRequestBytes: 400, maxOutputTokens: 256, sequence: 1, modelPricing: pricing, onReserved: () => {} })).toBe(true);
    expect(ok.billing[0]).toMatchObject({ path: "/internal/usage/llm-tokens/reservations/reserve", body: { run_id: "run-1" } });
    expect(ok.billing[0]!.body.estimated_tokens as number).toBeGreaterThan(0);

    const capped = makeDo({ reserveStatus: 402 });
    expect(await capped.dobj.reserveRunInferenceCost({ ...base, serializedRequestBytes: 400, maxOutputTokens: 256, sequence: 1, modelPricing: pricing, onReserved: () => {} })).toBe(false);
  });

  it("keeps a platform run unpriced when OpenRouter omits its cost receipt", async () => {
    const { dobj, billing } = makeDo();
    const pricing = platformModelPricing(GLM_5_3_FLASH_MODEL)!;
    await dobj.settleRunBilling({ ...base, hasSpendCap: false, tokensUsed: 1500, inputTokens: 1000, outputTokens: 500, notes: [], modelPricing: pricing,
      openRouterPayer: "platform", llmQuotaReserved: true });
    const settle = billing.find((b) => b.path.endsWith("/reservations/settle"))!;
    expect(settle.body).toMatchObject({ run_id: "run-1", actual_tokens: 1500, model_id: GLM_5_3_FLASH_MODEL,
      rate_card_version: OPENROUTER_PLAN_FALLBACK_RATE_CARD, price_missing: true });
    expect(settle.body).not.toHaveProperty("charge_micros");
    expect(settle.body).not.toHaveProperty("cost_credits");
    expect(billing.some((b) => b.body.event_type === "llm_tokens_byok")).toBe(false);
  });

  it("bills the provider-reported cost when every call reported one", async () => {
    const { dobj, billing } = makeDo();
    await dobj.settleRunBilling({ ...base, tokensUsed: 1500, inputTokens: 1000, outputTokens: 500, notes: [], modelPricing: platformModelPricing(GLM_5_3_FLASH_MODEL)!,
      openRouterPayer: "platform", llmQuotaReserved: true, providerCostUsd: 0.0003 });
    const settle = billing.find((b) => b.path.endsWith("/reservations/settle"))!.body;
    expect(settle).toMatchObject({ charge_micros: chargeMicrosFromProviderCost(0.0003), rate_card_version: "openrouter-usage-cost" });
    expect(settle).not.toHaveProperty("cost_credits");
  });

  it("meters a person's project run (Space chat runs in the Space bot project) against the plan quota", async () => {
    const pricing = platformModelPricing(GLM_5_3_FLASH_MODEL)!;
    const reserve = makeDo();
    let kinds: string[] = [];
    expect(await reserve.dobj.reserveRunInferenceCost({ ...base, projectId: "p1", hasSpendCap: false, serializedRequestBytes: 400, maxOutputTokens: 256, sequence: 1,
      modelPricing: pricing, onReserved: (kind: string) => { kinds.push(kind); } })).toBe(true);
    expect(reserve.billing[0]).toMatchObject({ path: "/internal/usage/llm-tokens/reservations/reserve" });
    expect(kinds).toEqual(["plan"]);
    const capped = makeDo({ reserveStatus: 402 });
    expect(await capped.dobj.reserveRunInferenceCost({ ...base, projectId: "p1", hasSpendCap: false, serializedRequestBytes: 400, maxOutputTokens: 256, sequence: 1,
      modelPricing: pricing, onReserved: () => {} })).toBe(false);

    const settle = makeDo();
    await settle.dobj.settleRunBilling({ ...base, projectId: "p1", tokensUsed: 1500, inputTokens: 1000, outputTokens: 500, notes: [], modelPricing: pricing,
      openRouterPayer: "platform", llmQuotaReserved: true });
    expect(settle.billing.some((b) => b.path.endsWith("/reservations/settle"))).toBe(true);
    expect(settle.billing.some((b) => b.body.event_type === "project_llm_tokens")).toBe(false);
    kinds = [];
  });

  it("BYOK settles ledger-only: not_billable, no quota or credit charge", async () => {
    const { dobj, billing } = makeDo();
    await dobj.settleRunBilling({ ...base, tokensUsed: 900, inputTokens: 600, outputTokens: 300, notes: [], openRouterPayer: "byok" });
    expect(billing.some((b) => b.path.endsWith("/reservations/settle"))).toBe(false);
    expect(billing.find((b) => b.body.event_type === "llm_tokens_byok")!.body).toMatchObject({
      event_type: "llm_tokens_byok", quantity: 900, payer_kind: "unknown", decision: "not_billable", charge_micros: 0, provider: "openrouter", model_id: GLM_5_3_FLASH_MODEL });
  });
});
