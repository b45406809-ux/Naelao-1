import { afterEach, describe, expect, it, vi } from "vitest";
import { NaelaoAgentDO } from "../../workers/agents/src/do/NaelaoAgentDO.js";
import { createDOSqlStorage } from "./helpers/sqlite-do-shim.js";

// §A1.26: exercise the current monthly quota gate directly. The retired /run route returns 410,
// while /script/run resolves every run to a Space Bot Project and follows the project-cap branch.
// This unit isolates the tenant quota branch without changing either route's admission behavior.

function makeBillingWorker(opts: {
  llmAllowed?: boolean;
  infraAllowed?: boolean;
  infraUnreachable?: boolean;
}) {
  const calls: string[] = [];
  const fetcher = {
    async fetch(input: RequestInfo) {
      const req = input as Request;
      const url = new URL(typeof input === "string" ? input : req.url);
      calls.push(url.pathname);
      if (url.pathname.endsWith("/internal/usage/llm-tokens/check")) {
        return Response.json({
          allowed: opts.llmAllowed ?? true,
          current: 0,
          limit: 100_000,
        });
      }
      if (url.pathname.endsWith("/internal/usage/infra-credits/check")) {
        if (opts.infraUnreachable)
          throw new Error("synthetic billing service outage");
        return Response.json({
          allowed: opts.infraAllowed ?? true,
          current: 0,
          limit: 5_000,
        });
      }
      return new Response("not found", { status: 404 });
    },
  } as unknown as Fetcher;
  return { fetcher, calls };
}

async function checkMonthlyQuota(
  BILLING_WORKER: Fetcher,
  opts: { userId: string; callerRole: string }
) {
  const providerFetch = vi.fn(async () => {
    throw new Error("quota helper must not dispatch a provider request");
  });
  vi.stubGlobal("fetch", providerFetch);
  const ctx = {
    storage: {
      sql: createDOSqlStorage(),
      getAlarm: async () => null,
      setAlarm: async () => {},
      deleteAlarm: async () => {},
    },
  };
  const agent = new NaelaoAgentDO(
    ctx as never,
    {
      PLATFORM_SECRET: "synthetic-test-secret",
      BILLING_WORKER,
    } as never
  );
  const runGate = (
    agent as unknown as {
      enforceRunGates(options: {
        spaceId: string;
        tenantId: string;
        userId: string;
        callerRole: string;
      }): Promise<{ ok: boolean; response?: Response }>;
    }
  ).enforceRunGates;
  const result = await runGate.call(agent, {
    spaceId: "space-fixture",
    tenantId: "tenant-fixture",
    userId: opts.userId,
    callerRole: opts.callerRole,
  });
  return { result, providerFetch };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("NaelaoAgentDO — builder infra-credits quota gate (enforceRunGates)", () => {
  it("rejects with 402 infra_quota_exceeded when the tenant monthly infra ceiling is hit", async () => {
    const { fetcher: BILLING_WORKER, calls } = makeBillingWorker({
      infraAllowed: false,
    });
    const { result, providerFetch } = await checkMonthlyQuota(BILLING_WORKER, {
      userId: "owner-1",
      callerRole: "owner",
    });
    expect(result.ok).toBe(false);
    expect(result.response?.status).toBe(402);
    expect(await result.response?.json()).toMatchObject({
      error_code: "infra_quota_exceeded",
    });
    expect(calls).toContain("/internal/usage/infra-credits/check");
    expect(providerFetch).not.toHaveBeenCalled();
  });

  it("allows a tenant inside both monthly quotas", async () => {
    const { fetcher: BILLING_WORKER, calls } = makeBillingWorker({
      llmAllowed: true,
      infraAllowed: true,
    });
    const { result, providerFetch } = await checkMonthlyQuota(BILLING_WORKER, {
      userId: "owner-1",
      callerRole: "owner",
    });
    expect(result.ok).toBe(true);
    expect(calls).toContain("/internal/usage/llm-tokens/check");
    expect(calls).toContain("/internal/usage/infra-credits/check");
    expect(providerFetch).not.toHaveBeenCalled();
  });

  it("tolerates a transient infra precheck error after checking the LLM quota", async () => {
    const { fetcher: BILLING_WORKER, calls } = makeBillingWorker({
      infraUnreachable: true,
    });
    const { result, providerFetch } = await checkMonthlyQuota(BILLING_WORKER, {
      userId: "owner-1",
      callerRole: "owner",
    });
    expect(result.ok).toBe(true);
    expect(calls).toContain("/internal/usage/llm-tokens/check");
    expect(calls).toContain("/internal/usage/infra-credits/check");
    expect(providerFetch).not.toHaveBeenCalled();
  });

  it("applies the infra quota to a signed-in assistant user", async () => {
    const { fetcher: BILLING_WORKER, calls } = makeBillingWorker({
      infraAllowed: false,
    });
    const { result, providerFetch } = await checkMonthlyQuota(BILLING_WORKER, {
      userId: "enduser-1",
      callerRole: "product_end_user",
    });
    expect(result.ok).toBe(false);
    expect(result.response?.status).toBe(402);
    expect(calls).toContain("/internal/usage/infra-credits/check");
    expect(providerFetch).not.toHaveBeenCalled();
  });
});
