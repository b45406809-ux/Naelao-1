import { describe, expect, it } from "vitest";
import { mintInternalToken } from "@naelao/http";
import { createFakeD1 } from "../../../tests/stubs/d1-sqlite.js";
import worker from "./index.js";

const tenant = "tenant-stream", otherTenant = "other-stream-tenant", space = "space-stream";
const secret = "run-stream-entitlement-test-secret";

function harness(tier: string, requestTenant = tenant) {
  const db = createFakeD1([
    "CREATE TABLE orgs(id TEXT PRIMARY KEY, plan_tier TEXT)",
    `INSERT INTO orgs VALUES('${tenant}', '${tier}'), ('${otherTenant}', '${tier}')`,
    "CREATE TABLE spaces(id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, created_by TEXT)",
    "CREATE TABLE products(id TEXT PRIMARY KEY,tenant_id TEXT); CREATE TABLE product_end_users(product_space_id TEXT,end_user_id TEXT); CREATE TABLE product_user_subscriptions(product_id TEXT,end_user_id TEXT,plan_tier TEXT,status TEXT,current_period_end TEXT);",
    `INSERT INTO spaces(id,tenant_id) VALUES('${space}', '${tenant}')`,
  ]);
  const waitUntil: Promise<unknown>[] = [];
  const env = { ENVIRONMENT: "staging", PLATFORM_SECRET: secret, PLATFORM_DB: db };
  return {
    fetch: async (callerTenant = tenant) => worker.fetch(new Request(
      `https://agents.test/spaces/${space}/sessions/session-stream/agent/runs/run-stream/stream`,
      { headers: { "x-naelao-tenant-id": callerTenant,
        "x-naelao-internal-token": await mintInternalToken(secret, callerTenant) } },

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

  it.each(["business", "free"])("conceals another tenant's Space on the %s plan before checking the streaming feature", async tier => {
    const h = harness(tier);
    const response = await h.fetch(otherTenant);
    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).not.toContain("text/event-stream");
    await expect(response.json()).resolves.not.toMatchObject({ error_code: "feature_not_available" });
    expect(h.waitUntil).toHaveLength(0);
  });

  it("denies a tenant that does not own the Space before scheduling stream work", async () => {
    const h = harness("business");
    const response = await h.fetch("tenant-other");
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
