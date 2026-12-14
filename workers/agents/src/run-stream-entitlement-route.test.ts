import { describe, expect, it } from "vitest";
import { mintInternalToken } from "@naelao/http";
import { createFakeD1 } from "../../../tests/stubs/d1-sqlite.js";
import worker from "./index.js";

const tenant = "tenant-stream", space = "space-stream";
const secret = "run-stream-entitlement-test-secret";

function harness(tier: string, requestTenant = tenant) {
  const db = createFakeD1([
    "CREATE TABLE orgs(id TEXT PRIMARY KEY, plan_tier TEXT)",
    `INSERT INTO orgs VALUES('${tenant}', '${tier}')`,
    "CREATE TABLE spaces(id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL)",
    `INSERT INTO spaces VALUES('${space}', '${tenant}')`,
  ]);
  const waitUntil: Promise<unknown>[] = [];
  const env = { ENVIRONMENT: "staging", PLATFORM_SECRET: secret, PLATFORM_DB: db };
  return {
    fetch: async () => worker.fetch(new Request(
      `https://agents.test/spaces/${space}/sessions/session-stream/agent/runs/run-stream/stream`,
      { headers: { "x-naelao-tenant-id": requestTenant,
        "x-naelao-internal-token": await mintInternalToken(secret, requestTenant) } },
    ), env as never, { waitUntil(promise: Promise<unknown>) { waitUntil.push(promise); } } as never),
    waitUntil,
  };
}

describe("run stream entitlement route", () => {
  it("allows a paid tenant with SSE streaming", async () => {
    const h = harness("business");
    const response = await h.fetch();
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/event-stream");
    expect(h.waitUntil).toHaveLength(1);
  });

  it("denies a tenant that does not own the Space before scheduling stream work", async () => {
    const h = harness("business", "tenant-other");
    const response = await h.fetch();
    expect(response.status).toBe(404);
    expect(h.waitUntil).toHaveLength(0);
  });

  it("returns the polling fallback refusal for a Free tenant", async () => {
    const h = harness("free");
    const response = await h.fetch();
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({
      error_code: "feature_not_available",
      message: "Live streaming is not included in this plan; progress updates by polling.",
    });
    expect(h.waitUntil).toHaveLength(0);
  });
});
