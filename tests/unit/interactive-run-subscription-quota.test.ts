import { afterEach, describe, expect, it, vi } from "vitest";
import { NaelaoAgentDO } from "../../workers/agents/src/do/NaelaoAgentDO.js";
import { createDOSqlStorage } from "./helpers/sqlite-do-shim.js";

describe("NaelaoAgentDO retired /run route", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("fails closed before quota, wallet, or provider dispatch", async () => {
    const providerFetch = vi.fn(async () => {
      throw new Error("retired route must not dispatch a provider request");
    });
    vi.stubGlobal("fetch", providerFetch);
    const billingCalls: string[] = [];
    const spaceCalls: string[] = [];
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
        BILLING_WORKER: {
          async fetch(input: RequestInfo) {
            const request = input as Request;
            billingCalls.push(new URL(request.url).pathname);
            return new Response("unexpected billing call", { status: 500 });
          },
        } as unknown as Fetcher,
        SPACES_WORKER: {
          async fetch(input: RequestInfo) {
            const request = input as Request;
            spaceCalls.push(new URL(request.url).pathname);
            return new Response("unexpected Spaces call", { status: 500 });
          },
        } as unknown as Fetcher,
      } as never
    );

    const response = await agent.fetch(
      new Request("http://agent-do/run", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          goal: "synthetic fixture",
          spaceId: "space-fixture",
          tenantId: "tenant-fixture",
        }),
      })
    );

    expect(response.status).toBe(410);
    expect(await response.json()).toMatchObject({
      error_code: "legacy_run_retired",
    });
    expect(billingCalls).toEqual([]);
    expect(spaceCalls).toEqual([]);
    expect(providerFetch).not.toHaveBeenCalled();
  });
});
