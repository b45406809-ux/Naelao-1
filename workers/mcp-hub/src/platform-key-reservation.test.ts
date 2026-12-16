// D11.M3.3 platform-key metering: a call on Naelao's own provider key is reserved synchronously before the
// upstream request. If the billing sink cannot record it, the call is refused (fail closed), so no
// platform-key call can go unmetered.
import { afterEach, describe, expect, it, vi } from "vitest";
import worker, { reservePlatformKeyUsage, type Env } from "./index.js";

function billing(status: number | "throw", seen: Request[] = []) {
  return {
    fetch: vi.fn(async (request: Request) => {
      seen.push(request);
      if (status === "throw") throw new Error("binding_down");
      return Response.json({ recorded: status < 300 }, { status });
    }),
  } as unknown as Fetcher;
}

describe("D11.M3.3 synchronous platform-key reservation", () => {
  it("records the usage event and resolves only after the sink accepted it", async () => {
    const seen: Request[] = [];
    const env = { PLATFORM_SECRET: "test-secret", BILLING_WORKER: billing(201, seen) } as unknown as Env;
    const result = await reservePlatformKeyUsage(env, "tenant-a", "space-a", "pipedream");
    expect(result).toEqual({ ok: true });
    expect(seen).toHaveLength(1);
    expect(await seen[0]!.json()).toMatchObject({ event_type: "platform_connector_key", space_id: "space-a", connector_provider: "pipedream", decision: "allowed" });
  });

  it.each([
    ["no billing binding", undefined],
    ["the billing binding throws", "throw" as const],
    ["the billing sink returns 503", 503],
  ])("refuses the call with metering_unavailable when %s", async (_label, behaviour) => {
    const env = { PLATFORM_SECRET: "test-secret", BILLING_WORKER: behaviour === undefined ? undefined : billing(behaviour) } as unknown as Env;
    expect(await reservePlatformKeyUsage(env, "tenant-a", "space-a", "composio"))
      .toEqual({ ok: false, status: 503, errorCode: "metering_unavailable" });
  });
});

describe("D11.M3.3 composio execute route", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("does not call the provider when the platform-key reservation cannot be recorded", async () => {
    const outbound = vi.fn(async () => Response.json({ successful: true, data: {} }));
    vi.stubGlobal("fetch", outbound);
    const env = {
      ENVIRONMENT: "test",
      PLATFORM_SECRET: "secret",
      COMPOSIO_API_KEY: "platform-key",
      PLATFORM_DB: {
        prepare: vi.fn(() => ({ bind: vi.fn(() => ({ first: vi.fn(async () => ({ active: 1 })), all: vi.fn(async () => ({ results: [] })) })) })),
      } as unknown as D1Database,
    } as unknown as Env;
    const { mintInternalToken } = await import("@naelao/http");
    const response = await worker.fetch!(new Request("https://mcp/connectors/composio/execute", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-naelao-tenant-id": "tenant-a",
        "x-naelao-space-id": "space-a",
        "x-naelao-internal-token": await mintInternalToken("secret", "tenant-a"),
      },
      body: JSON.stringify({ connection_id: "account-a", action: "GMAIL_LIST_MESSAGES", arguments: {} }),
    }), env, {} as ExecutionContext);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error_code: "metering_unavailable" });
    expect(outbound).not.toHaveBeenCalled();
  });
});
