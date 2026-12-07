import { afterEach, describe, expect, it, vi } from "vitest";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { createDeferredOpenRouterPriceJob } from "../shared/deferred-openrouter-price.js";
import { NaelaoAgentDO } from "./NaelaoAgentDO.js";

function agentWithJobs(jobs: Map<string, unknown>, billingFetch: (request: Request) => Promise<Response>) {
  const sql = createDOStorage();
  const storage = {
    ...sql,
    list: async ({ prefix = "", limit = 1000 }: { prefix?: string; limit?: number }) => new Map([...jobs].filter(([key]) => key.startsWith(prefix)).slice(0, limit)),
    put: async (key: string, value: unknown) => { jobs.set(key, value); },
    setAlarm: async () => {},
    deleteAlarm: async () => {},
  };
  const billing = { fetch: vi.fn(billingFetch) };
  const agent = new NaelaoAgentDO({ storage, id: { toString: () => "test-agent" } } as never,
    { PLATFORM_SECRET: "test-secret", BILLING_WORKER: billing, OPENROUTER_API_KEY: "test-openrouter-key" } as never);
  return { agent, billing };
}

afterEach(() => vi.unstubAllGlobals());

describe("deferred OpenRouter price reconciliation", () => {
  it("queries each saved generation and reprices the missing ledger row once", async () => {
    const now = Date.now();
    const job = createDeferredOpenRouterPriceJob({ tenantId: "tenant-1", runId: "run-1", reservationId: "run-1",
      model: "openrouter/vendor/model", generationIds: ["gen-abc-123"], inputTokens: 80, outputTokens: 20, maxChargeMicros: 15_000 }, now - 1_000);
    const jobs = new Map<string, unknown>([["llm-deferred-price:run-1", { ...job, nextAttemptAt: 0 }]]);
    const generationFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      expect(new URL(String(input)).searchParams.get("id")).toBe("gen-abc-123");
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer test-openrouter-key");
      return Response.json({ data: { id: "gen-abc-123", model: "openrouter/vendor/model", tokens_prompt: 80,
        tokens_completion: 20, total_cost: 0.001, created_at: new Date(now).toISOString() } });
    });
    vi.stubGlobal("fetch", generationFetch);
    const { agent, billing } = agentWithJobs(jobs, async (request) => {
      expect(new URL(request.url).pathname).toBe("/internal/usage/llm-tokens/reservations/reprice");
      expect(await request.json()).toMatchObject({ run_id: "run-1", provider_cost_usd: 0.001, charge_micros: 1_150, price_status: "priced" });
      return Response.json({ repriced: true });
    });

    await (agent as unknown as { reconcileDeferredOpenRouterPrices(): Promise<void> }).reconcileDeferredOpenRouterPrices();

    expect(generationFetch).toHaveBeenCalledOnce();
    expect(billing.fetch).toHaveBeenCalledOnce();
    expect(jobs.get("llm-deferred-price:run-1")).toMatchObject({ status: "settled", settledChargeMicros: 1_150, providerCostUsd: 0.001 });
  });

  it("uses the saved headroom list price only after the deadline", async () => {
    const now = Date.now();
    const job = createDeferredOpenRouterPriceJob({ tenantId: "tenant-1", runId: "run-2", reservationId: "run-2",
      model: "openrouter/vendor/unlisted", generationIds: ["gen-def-456"], inputTokens: 10, outputTokens: 10,
      maxChargeMicros: 50_000, fallbackInputUsdPerToken: 0.000002, fallbackOutputUsdPerToken: 0.000004 }, now - 24 * 60 * 60_000);
    const jobs = new Map<string, unknown>([["llm-deferred-price:run-2", { ...job, status: "fallback_due", nextAttemptAt: 0 }]]);
    const { agent, billing } = agentWithJobs(jobs, async (request) => {
      expect(await request.json()).toMatchObject({ run_id: "run-2", charge_micros: 60, price_status: "estimated" });
      return Response.json({ repriced: true });
    });
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);

    await (agent as unknown as { reconcileDeferredOpenRouterPrices(): Promise<void> }).reconcileDeferredOpenRouterPrices();

    expect(fetch).not.toHaveBeenCalled();
    expect(billing.fetch).toHaveBeenCalledOnce();
    expect(jobs.get("llm-deferred-price:run-2")).toMatchObject({ status: "estimated", settledChargeMicros: 60 });
  });
});
