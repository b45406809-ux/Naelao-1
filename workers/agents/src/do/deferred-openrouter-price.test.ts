import { afterEach, describe, expect, it, vi } from "vitest";
import { mintInternalToken } from "@naelao/http";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { createDeferredOpenRouterPriceJob } from "../shared/deferred-openrouter-price.js";
import { NaelaoAgentDO } from "./NaelaoAgentDO.js";

function agentWithJobs(jobs: Map<string, unknown>, billingFetch: (request: Request) => Promise<Response>, spendFetch?: (request: Request) => Promise<Response>) {
  const sql = createDOStorage();
  const storage = {
    ...sql,
    list: async ({ prefix = "", limit = 1000 }: { prefix?: string; limit?: number }) => new Map([...jobs].filter(([key]) => key.startsWith(prefix)).slice(0, limit)),
    put: async (key: string, value: unknown) => { jobs.set(key, value); },
    delete: async (key: string) => jobs.delete(key),
    setAlarm: async () => {},
    deleteAlarm: async () => {},
  };
  const billing = { fetch: vi.fn(billingFetch) };
  const spaces = spendFetch ? { fetch: vi.fn(spendFetch) } : undefined;
  const agent = new NaelaoAgentDO({ storage, id: { toString: () => "test-agent" } } as never,
    { PLATFORM_SECRET: "test-secret", BILLING_WORKER: billing, OPENROUTER_API_KEY: "test-openrouter-key", ...(spaces ? { SPACES_WORKER: spaces } : {}) } as never);
  return { agent, billing, spaces };
}

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("deferred OpenRouter price reconciliation", () => {
  it("defers an initial missing-cost run and reprices its linked reservation once after a matching generation receipt", async () => {
    vi.useFakeTimers();
    const start = new Date("2026-12-12T14:00:00.000Z").getTime();
    vi.setSystemTime(start);
    const runId = "run-initial-missing-cost";
    const generationId = "gen-initial-123";
    const reservationId = `${runId}:1`;
    const maxChargeMicros = 15_000;
    const jobs = new Map<string, unknown>([[`llm-price-reservation:${runId}:1`, { reservationId, maxChargeMicros }]]);
    const usageEvents: Array<Record<string, unknown>> = [];
    const reprices: Array<Record<string, unknown>> = [];
    const billingFetch = vi.fn(async (request: Request) => {
      const path = new URL(request.url).pathname;
      const body = await request.json() as Record<string, unknown>;
      if (path === "/billing/usage") {
        usageEvents.push(body);
        return Response.json({ accepted: true }, { status: 201 });
      }
      if (path.endsWith("/reservations/reprice")) {
        reprices.push(body);
        return Response.json({ repriced: true, deduplicated: reprices.length > 1 });
      }
      throw new Error(`unexpected_billing_route:${path}`);
    });
    const generationFetch = vi.fn(async (input: string | URL | Request) => {
      expect(new URL(String(input)).searchParams.get("id")).toBe(generationId);
      return Response.json({ data: { id: generationId, model: "openrouter/vendor/model", tokens_prompt: 80,
        tokens_completion: 20, total_cost: 0.001, created_at: new Date(start).toISOString() } });
    });
    vi.stubGlobal("fetch", generationFetch);
    const { agent, billing } = agentWithJobs(jobs, billingFetch);
    (agent as unknown as { ensureInit(): void }).ensureInit();
    const settle = (agent as unknown as { settleRunBilling(params: Record<string, unknown>): Promise<void> }).settleRunBilling.bind(agent);

    await settle({ spaceId: "space-1", tenantId: "tenant-1", projectId: "project-1", hasSpendCap: false,
      tokensUsed: 100, inputTokens: 80, outputTokens: 20, model: "openrouter/vendor/model", notes: [], runId,
      providerGenerationIds: [generationId] });

    expect(jobs.get(`llm-deferred-price:${runId}`)).toMatchObject({ status: "pending", tenantId: "tenant-1", runId,
      reservationId: runId, generationIds: [generationId], maxChargeMicros, inputTokens: 80, outputTokens: 20 });
    expect(usageEvents).toHaveLength(1);
    expect(usageEvents[0]).toMatchObject({ run_id: runId, idempotency_key: `run:${runId}:project-llm`,
      quantity: 100, unit: "tokens", price_missing: true, price_cap_micros: maxChargeMicros });
    expect(usageEvents[0]).not.toHaveProperty("charge_micros");
    expect(usageEvents[0]).not.toHaveProperty("cost_credits");
    expect(reprices).toHaveLength(0);
    expect(generationFetch).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1_000);
    await agent.alarm();

    expect(generationFetch).toHaveBeenCalledOnce();
    expect(reprices).toEqual([{ run_id: runId, provider_cost_usd: 0.001, charge_micros: 1_150, price_status: "priced", price_capped: false }]);
    expect(jobs.get(`llm-deferred-price:${runId}`)).toMatchObject({ status: "settled", settledChargeMicros: 1_150,
      providerCostUsd: 0.001, reservationId: runId, generationIds: [generationId], maxChargeMicros });
    expect(billing.fetch).toHaveBeenCalledTimes(2);

    await agent.alarm();
    expect(generationFetch).toHaveBeenCalledOnce();
    expect(reprices).toHaveLength(1);
    expect(billing.fetch).toHaveBeenCalledTimes(2);
    expect(usageEvents).toHaveLength(1);
  });

  it("waits until retry time, bounds each lookup, and retains invalid receipt review without billing", async () => {
    vi.useFakeTimers();
    const start = new Date("2026-12-12T12:00:00.000Z").getTime();
    vi.setSystemTime(start);
    const job = createDeferredOpenRouterPriceJob({ tenantId: "tenant-1", runId: "run-due", reservationId: "reservation-due",
      model: "openrouter/vendor/model", generationIds: ["gen-due-123"], inputTokens: 8, outputTokens: 2,
      maxChargeMicros: 20_000 }, start);
    const jobs = new Map<string, unknown>([["llm-deferred-price:run-due", { ...job, status: "retry", attempts: 1,
      nextAttemptAt: start + 30_000, failure: "generation_lookup_http_503" }]]);
    let providerCalls = 0;
    const providerFetch = vi.fn(async () => {
      providerCalls++;
      return providerCalls === 1
        ? new Response(null, { status: 503, headers: { "retry-after": "30" } })
        : Response.json({ data: { id: "gen-due-123", model: "openrouter/wrong-model", tokens_prompt: 8,
          tokens_completion: 2, total_cost: 0.001, created_at: new Date(start).toISOString() } });
    });
    vi.stubGlobal("fetch", providerFetch);
    const { agent, billing } = agentWithJobs(jobs, async () => Response.json({ repriced: true }));
    const reconcile = () => agent.alarm();

    await reconcile();
    expect(providerFetch).not.toHaveBeenCalled();
    expect(billing.fetch).not.toHaveBeenCalled();
    vi.advanceTimersByTime(30_000);
    await reconcile();
    expect(providerFetch).toHaveBeenCalledOnce();
    expect(jobs.get("llm-deferred-price:run-due")).toMatchObject({ status: "retry", attempts: 2,
      runId: "run-due", reservationId: "reservation-due", maxChargeMicros: 20_000 });
    await reconcile();
    expect(providerFetch).toHaveBeenCalledOnce();
    expect(billing.fetch).not.toHaveBeenCalled();

    vi.advanceTimersByTime(60_000);
    await reconcile();
    expect(providerFetch).toHaveBeenCalledTimes(2);
    expect(billing.fetch).not.toHaveBeenCalled();
    expect(jobs.get("llm-deferred-price:run-due")).toMatchObject({ status: "review", nextAttemptAt: 0,
      attempts: 2, failure: "generation_receipt_unverifiable", runId: "run-due", reservationId: "reservation-due",
      generationIds: ["gen-due-123"], maxChargeMicros: 20_000 });
  });

  it("moves an exhausted retry to durable review without settling or losing reservation identity", async () => {
    vi.useFakeTimers();
    const start = new Date("2026-12-12T15:00:00.000Z").getTime();
    vi.setSystemTime(start);
    const job = createDeferredOpenRouterPriceJob({ tenantId: "tenant-1", runId: "run-exhausted", reservationId: "reservation-exhausted",
      model: "openrouter/vendor/model", generationIds: ["gen-exhausted-123"], inputTokens: 8, outputTokens: 2,
      maxChargeMicros: 20_000 }, start - 1_000);
    const jobs = new Map<string, unknown>([["llm-deferred-price:run-exhausted", { ...job, status: "retry", attempts: 11,
      nextAttemptAt: start, failure: "generation_lookup_http_503" }]]);
    const providerFetch = vi.fn(async () => new Response(null, { status: 503, headers: { "retry-after": "30" } }));
    vi.stubGlobal("fetch", providerFetch);
    const { agent, billing } = agentWithJobs(jobs, async () => { throw new Error("exhausted retries must not bill"); });

    await agent.alarm();

    expect(providerFetch).toHaveBeenCalledOnce();
    expect(jobs.get("llm-deferred-price:run-exhausted")).toMatchObject({ status: "review", attempts: 12,
      nextAttemptAt: 0, failure: "generation_lookup_http_503", tenantId: "tenant-1", runId: "run-exhausted",
      reservationId: "reservation-exhausted", generationIds: ["gen-exhausted-123"], maxChargeMicros: 20_000 });
    expect(billing.fetch).not.toHaveBeenCalled();
  });

  it("does not let plan overage admission bypass a Project spend cap", async () => {
    const jobs = new Map<string, unknown>();
    const { agent, billing, spaces } = agentWithJobs(jobs, async () => Response.json({ reserved: true, overage: true }, { status: 201 }), async (request) => {
      expect(new URL(request.url).pathname).toBe("/spaces/space-1/projects/project-1/spend");
      expect(await request.json()).toMatchObject({ action: "reserve", run_id: "run-overage", credits: expect.any(Number) });
      return Response.json({ error_code: "spend_capped" }, { status: 402 });
    });
    const reservedKinds: string[] = [];
    const allowed = await (agent as unknown as { reserveRunInferenceCost(args: Record<string, unknown>): Promise<boolean> }).reserveRunInferenceCost({
      spaceId: "space-1", tenantId: "tenant-1", projectId: "project-1", userId: "member-1", callerRole: "owner", hasSpendCap: true,
      runId: "run-overage", model: "openrouter/vendor/model", serializedRequestBytes: 100, maxOutputTokens: 100, sequence: 1,
      modelPricing: { inputUsdPerToken: 0.000001, outputUsdPerToken: 0.000001 }, onReserved: (kind: string) => reservedKinds.push(kind),
    });
    expect(allowed).toBe(false);
    expect(billing.fetch).toHaveBeenCalledOnce();
    expect(spaces?.fetch).toHaveBeenCalledOnce();
    expect(reservedKinds).toEqual(["plan"]);
  });

  it("persists the admission cap alongside each successful plan reservation", async () => {
    const jobs = new Map<string, unknown>();
    let admittedBody: Record<string, unknown> = {};
    const { agent } = agentWithJobs(jobs, async (request) => {
      admittedBody = await request.json() as Record<string, unknown>;
      return Response.json({ reserved: true }, { status: 201 });
    });
    const reserved = await (agent as unknown as { reserveRunInferenceCost(args: Record<string, unknown>): Promise<boolean> }).reserveRunInferenceCost({
      spaceId: "space-1", tenantId: "tenant-1", projectId: undefined, userId: undefined, callerRole: "viewer", hasSpendCap: false,
      runId: "run-reserve", model: "openrouter/vendor/model", serializedRequestBytes: 100, maxOutputTokens: 100, sequence: 1,
      modelPricing: { inputUsdPerToken: 0.000001, outputUsdPerToken: 0.000001 }, onReserved: () => {},
    });
    expect(reserved).toBe(true);
    expect(admittedBody.max_charge_micros).toBeGreaterThan(0);
    expect(jobs.get("llm-price-reservation:run-reserve:1")).toMatchObject({ maxChargeMicros: admittedBody.max_charge_micros,
      reservationId: "run-reserve:1" });
  });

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
      maxChargeMicros: 50_000, fallbackInputUsdPerToken: 0.000002, fallbackOutputUsdPerToken: 0.000004,
      spaceId: "space-1", projectId: "project-1", projectSpendReserved: true }, now - 24 * 60 * 60_000);
    const jobs = new Map<string, unknown>([["llm-deferred-price:run-2", { ...job, status: "fallback_due", nextAttemptAt: 0 }]]);
    const { agent, billing, spaces } = agentWithJobs(jobs, async (request) => {
      expect(await request.json()).toMatchObject({ run_id: "run-2", charge_micros: 60, price_status: "estimated" });
      return Response.json({ repriced: true });
    }, async (request) => {
      expect(new URL(request.url).pathname).toBe("/spaces/space-1/projects/project-1/spend");
      expect(await request.json()).toMatchObject({ action: "adjust_settlement", run_id: "run-2", adjustment_id: "deferred-price:run-2", credits: 1 });
      return Response.json({ adjusted: true });
    });
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);

    await (agent as unknown as { reconcileDeferredOpenRouterPrices(): Promise<void> }).reconcileDeferredOpenRouterPrices();

    expect(fetch).not.toHaveBeenCalled();
    expect(billing.fetch).toHaveBeenCalledOnce();
    expect(spaces?.fetch).toHaveBeenCalledOnce();
    expect(jobs.get("llm-deferred-price:run-2")).toMatchObject({ status: "estimated", settledChargeMicros: 60 });
  });

  it("replays settlement after a lost acknowledgement across a Durable Object restart", async () => {
    const now = Date.now();
    const job = createDeferredOpenRouterPriceJob({ tenantId: "tenant-1", runId: "run-3", reservationId: "run-3",
      model: "openrouter/vendor/model", generationIds: ["gen-ghi-789"], inputTokens: 80, outputTokens: 20, maxChargeMicros: 15_000 }, now - 1_000);
    const jobs = new Map<string, unknown>([["llm-deferred-price:run-3", { ...job, status: "awaiting_settlement", actualTokens: 100,
      rateCardVersion: "test-card", nextAttemptAt: 0 }]]);
    let settlementCalls = 0;
    const settlementBodies: Array<Record<string, unknown>> = [];
    let reprices = 0;
    const billingFetch = vi.fn(async (request: Request) => {
      const path = new URL(request.url).pathname;
      if (path.endsWith("/settle")) {
        settlementCalls++;
        settlementBodies.push(await request.clone().json() as Record<string, unknown>);
        return settlementCalls === 1 ? Response.json({ error_code: "temporary" }, { status: 503 }) : Response.json({ settled: true, max_charge_micros: 15_000 });
      }
      if (path.endsWith("/reprice")) { reprices++; return Response.json({ repriced: true }); }
      throw new Error(`unexpected_billing_route:${path}`);
    });
    const createAgent = () => agentWithJobs(jobs, billingFetch).agent;
    const generationFetch = vi.fn(async () => Response.json({ data: { id: "gen-ghi-789", model: "openrouter/vendor/model",
      tokens_prompt: 80, tokens_completion: 20, total_cost: 0.001, created_at: new Date(now).toISOString() } }));
    vi.stubGlobal("fetch", generationFetch);

    await (createAgent() as unknown as { reconcileDeferredOpenRouterPrices(): Promise<void> }).reconcileDeferredOpenRouterPrices();
    expect(jobs.get("llm-deferred-price:run-3")).toMatchObject({ status: "awaiting_settlement", attempts: 1 });
    const afterRestart = jobs.get("llm-deferred-price:run-3") as { nextAttemptAt: number };
    jobs.set("llm-deferred-price:run-3", { ...afterRestart, nextAttemptAt: 0 });
    await (createAgent() as unknown as { reconcileDeferredOpenRouterPrices(): Promise<void> }).reconcileDeferredOpenRouterPrices();
    expect(jobs.get("llm-deferred-price:run-3")).toMatchObject({ status: "pending" });
    const pending = jobs.get("llm-deferred-price:run-3") as { nextAttemptAt: number };
    jobs.set("llm-deferred-price:run-3", { ...pending, nextAttemptAt: 0 });
    await (createAgent() as unknown as { reconcileDeferredOpenRouterPrices(): Promise<void> }).reconcileDeferredOpenRouterPrices();

    expect(settlementCalls).toBe(2);
    expect(settlementBodies).toEqual([1, 2].map(() => ({ run_id: "run-3", actual_tokens: 100,
      model_id: "openrouter/vendor/model", rate_card_version: "test-card", input_tokens: 80, output_tokens: 20,
      provider_generation_ids: ["gen-ghi-789"], price_missing: true })));
    expect(settlementBodies[0]).not.toHaveProperty("cost_credits");
    expect(reprices).toBe(1);
    expect(generationFetch).toHaveBeenCalledOnce();
    expect(jobs.get("llm-deferred-price:run-3")).toMatchObject({ status: "settled", settledChargeMicros: 1_150 });
  });

  it("replays a project spend adjustment after its acknowledgement is lost", async () => {
    const now = Date.now();
    const job = createDeferredOpenRouterPriceJob({ tenantId: "tenant-1", runId: "run-4", reservationId: "run-4",
      model: "openrouter/vendor/model", generationIds: ["gen-jkl-012"], inputTokens: 80, outputTokens: 20, maxChargeMicros: 15_000,
      spaceId: "space-1", projectId: "project-1", projectSpendReserved: true }, now - 1_000);
    const jobs = new Map<string, unknown>([["llm-deferred-price:run-4", { ...job, nextAttemptAt: 0 }]]);
    let spendCalls = 0;
    const { agent, billing, spaces } = agentWithJobs(jobs,
      async () => Response.json({ repriced: true, deduplicated: true }),
      async (request) => {
        expect(await request.json()).toMatchObject({ action: "adjust_settlement", run_id: "run-4",
          adjustment_id: "deferred-price:run-4", credits: 1 });
        spendCalls++;
        return spendCalls === 1 ? Response.json({ adjusted: true }, { status: 503 }) : Response.json({ adjusted: true, deduplicated: true });
      });
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ data: { id: "gen-jkl-012", model: "openrouter/vendor/model",
      tokens_prompt: 80, tokens_completion: 20, total_cost: 0.001, created_at: new Date(now).toISOString() } })));

    await (agent as unknown as { reconcileDeferredOpenRouterPrices(): Promise<void> }).reconcileDeferredOpenRouterPrices();
    expect(jobs.get("llm-deferred-price:run-4")).toMatchObject({ status: "retry", failure: "project_spend_adjustment_http_503" });
    const retry = jobs.get("llm-deferred-price:run-4") as { nextAttemptAt: number };
    jobs.set("llm-deferred-price:run-4", { ...retry, nextAttemptAt: 0 });
    const restarted = agentWithJobs(jobs, async (request) => {
      expect(new URL(request.url).pathname.endsWith("/reservations/reprice")).toBe(true);
      return Response.json({ repriced: true, deduplicated: true });
    }, async (request) => {
      expect(await request.json()).toMatchObject({ adjustment_id: "deferred-price:run-4", credits: 1 });
      spendCalls++;
      return Response.json({ adjusted: true, deduplicated: true });
    });
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ data: { id: "gen-jkl-012", model: "openrouter/vendor/model",
      tokens_prompt: 80, tokens_completion: 20, total_cost: 0.001, created_at: new Date(now).toISOString() } })));
    await (restarted.agent as unknown as { reconcileDeferredOpenRouterPrices(): Promise<void> }).reconcileDeferredOpenRouterPrices();

    expect(spendCalls).toBe(2);
    expect(billing.fetch).toHaveBeenCalledOnce();
    expect(spaces?.fetch).toHaveBeenCalledOnce();
    expect(restarted.spaces?.fetch).toHaveBeenCalledOnce();
    expect(jobs.get("llm-deferred-price:run-4")).toMatchObject({ status: "settled", settledChargeMicros: 1_150 });
  });

  it("persists and tenant-filters missing-price review items", async () => {
    const jobs = new Map<string, unknown>();
    const { agent } = agentWithJobs(jobs, async () => Response.json({}));
    const internal = agent as unknown as {
      persistDeferredPriceReview(input: { tenantId: string; runId: string; model: string; inputTokens: number; outputTokens: number; reason: string }): Promise<void>;
      handleDeferredPriceReviewList(request: Request): Promise<Response>;
    };
    await internal.persistDeferredPriceReview({ tenantId: "tenant-a", runId: "run-review", model: "openrouter/vendor/model",
      inputTokens: 5, outputTokens: 3, reason: "generation_id_missing" });
    jobs.set("llm-deferred-price-review:other", { tenantId: "tenant-b", runId: "private-run", status: "review", createdAt: Date.now() });

    const denied = await internal.handleDeferredPriceReviewList(new Request("http://agent/internal/billing/deferred-price-reviews", {
      headers: { "x-naelao-tenant-id": "tenant-a" },
    }));
    expect(denied.status).toBe(403);
    const response = await internal.handleDeferredPriceReviewList(new Request("http://agent/internal/billing/deferred-price-reviews", {
      headers: { "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": await mintInternalToken("test-secret", "tenant-a") },
    }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ items: [{ run_id: "run-review", reason: "generation_id_missing", status: "review" }] });
  });

  it("persists and retries a lost Billing reprice acknowledgement", async () => {
    const now = Date.now();
    const job = createDeferredOpenRouterPriceJob({ tenantId: "tenant-1", runId: "run-network", reservationId: "run-network",
      model: "openrouter/vendor/unlisted", generationIds: ["gen-net-123"], inputTokens: 10, outputTokens: 10, maxChargeMicros: 50_000,
      fallbackInputUsdPerToken: 0.000002, fallbackOutputUsdPerToken: 0.000004 }, now - 24 * 60 * 60_000);
    const jobs = new Map<string, unknown>([["llm-deferred-price:run-network", { ...job, status: "fallback_due", nextAttemptAt: 0 }]]);
    let calls = 0;
    const { agent, billing } = agentWithJobs(jobs, async () => {
      calls++;
      if (calls === 1) throw new Error("simulated lost response after server commit");
      return Response.json({ repriced: true, deduplicated: true });
    });

    await (agent as unknown as { reconcileDeferredOpenRouterPrices(): Promise<void> }).reconcileDeferredOpenRouterPrices();
    expect(jobs.get("llm-deferred-price:run-network")).toMatchObject({ status: "fallback_due", failure: "deferred_reconciliation_network_error" });
    const retryJob = jobs.get("llm-deferred-price:run-network") as { nextAttemptAt: number };
    jobs.set("llm-deferred-price:run-network", { ...retryJob, nextAttemptAt: 0 });
    await (agentWithJobs(jobs, async () => { calls++; return Response.json({ repriced: true, deduplicated: true }); }).agent as unknown as {
      reconcileDeferredOpenRouterPrices(): Promise<void>;
    }).reconcileDeferredOpenRouterPrices();

    expect(calls).toBe(2);
    expect(billing.fetch).toHaveBeenCalledOnce();
    expect(jobs.get("llm-deferred-price:run-network")).toMatchObject({ status: "estimated", settledChargeMicros: 60 });
  });
});
