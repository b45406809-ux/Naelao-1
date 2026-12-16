// P11 G1: billing self-service routes (plans catalogue, usage alerts) — request-level checks.
import { describe, expect, it } from "vitest";
import worker from "../../workers/billing/src/index";

const env = { PLATFORM_SECRET: "test-secret", ENVIRONMENT: "staging" } as never;
const ctx = {} as ExecutionContext;

describe("P11 G1 billing self-service routes", () => {
  it("lists the display plan catalogue without auth", async () => {
    const response = await worker.fetch!(new Request("https://billing/billing/plans"), env, ctx);
    expect(response.status).toBe(200);
    const body = await response.json() as { plans: Array<{ tier: string; monthly_price_usd: number }> };
    expect(body.plans.map(p => p.tier)).toEqual(["FREE", "STARTER", "PRO", "ENTERPRISE"]);
  });

  it("requires a tenant for usage alerts", async () => {
    const response = await worker.fetch!(new Request("https://billing/billing/usage-alerts"), env, ctx);
    expect(response.status).toBe(401);
  });

  it("rejects thresholds outside 50, 80, 100 before touching storage", async () => {
    const response = await worker.fetch!(new Request("https://billing/billing/usage-alerts?thresholds=90", {
      headers: { "x-naelao-tenant-id": "org_synthetic_1" } }), env, ctx);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error_code: "invalid_thresholds" });
  });

  it("serves the model catalog with the default model first (G9)", async () => {
    const response = await worker.fetch!(new Request("https://billing/billing/model-catalog"), env, ctx);
    expect(response.status).toBe(200);
    const body = await response.json() as { models: Array<{ model_id: string; is_default: boolean }> };
    expect(body.models[0]).toMatchObject({ model_id: "openrouter/z-ai/glm-5.3-flash", is_default: true });
  });
});
