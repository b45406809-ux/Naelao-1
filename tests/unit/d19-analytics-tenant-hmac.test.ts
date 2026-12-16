import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import analyticsWorker from "../../workers/analytics/src/index.js";
import { mintInternalToken } from "@naelao/http";
import { createFakeD1 } from "../stubs/d1-sqlite.js";

// D19.8.1 (T0-5): GET /metrics/tenant trusted the x-naelao-tenant-id header alone. Every other
// metrics route on this worker is gated by requireInternalHmac; this one must be too, and the
// HMAC check must run before the tenant lookup or the KV cache read.

const SECRET = "test-platform-secret";
const execCtx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
const ORG_MIGRATION = readFileSync(join(__dirname, "../../infra/migrations/0002_orgs.sql"), "utf8");

function makeEnv() {
  const fakeDb = createFakeD1([ORG_MIGRATION]);
  fakeDb.db.exec(`INSERT INTO orgs (id, name, owner_id, status) VALUES ('tenant-1', 'Tenant one', 'owner-1', 'active')`);
  const cacheGet = vi.fn(async () => null);
  const cachePut = vi.fn(async () => undefined);
  const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("unavailable", { status: 503 }));
  return {
    env: {
      ENVIRONMENT: "test",
      CF_ACCOUNT_ID: "acct",
      CF_ANALYTICS_API_TOKEN: "tok",
      ANALYTICS: { writeDataPoint() {} },
      METRICS_CACHE: { get: cacheGet, put: cachePut },
      PLATFORM_SECRET: SECRET,
      PLATFORM_DB: fakeDb,
    },
    cacheGet,
    cachePut,
    fetchSpy,
  };
}

describe("analytics worker — /metrics/tenant HMAC gate (D19.8.1, T0-5)", () => {
  it("rejects a request that carries only the tenant header (no internal token) with 403", async () => {
    const { env, cacheGet, fetchSpy } = makeEnv();
    const res = await analyticsWorker.fetch(
      new Request("https://analytics.naelao.com/metrics/tenant", {
        headers: { "x-naelao-tenant-id": "tenant-1" },
      }),
      env as never,
      execCtx,
    );
    fetchSpy.mockRestore();
    expect(res.status).toBe(403);
    expect(cacheGet).not.toHaveBeenCalled();
  });

  it("rejects a forged internal token signed with a different secret", async () => {
    const { env, cacheGet, fetchSpy } = makeEnv();
    const forged = await mintInternalToken("not-the-secret", "tenant-1");
    const res = await analyticsWorker.fetch(
      new Request("https://analytics.naelao.com/metrics/tenant", {
        headers: { "x-naelao-tenant-id": "tenant-1", "x-naelao-internal-token": forged },
      }),
      env as never,
      execCtx,
    );
    fetchSpy.mockRestore();
    expect(res.status).toBe(403);
    expect(cacheGet).not.toHaveBeenCalled();
  });

  it("accepts a request with a valid internal token for the same tenant", async () => {
    const { env, fetchSpy } = makeEnv();
    const token = await mintInternalToken(SECRET, "tenant-1");
    const res = await analyticsWorker.fetch(
      new Request("https://analytics.naelao.com/metrics/tenant", {
        headers: { "x-naelao-tenant-id": "tenant-1", "x-naelao-internal-token": token },
      }),
      env as never,
      execCtx,
    );
    fetchSpy.mockRestore();
    // Passes the gate; upstream Analytics Engine is unavailable in this test, so not 403.
    expect(res.status).not.toBe(403);
  });
});
