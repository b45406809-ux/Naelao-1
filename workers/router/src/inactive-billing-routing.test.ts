import { describe, expect, it, vi } from "vitest";
import { signJwt } from "@naelao/auth";
import type { Env } from "./env.js";
import worker from "./index.js";

const secret = "inactive-billing-router-test-secret";

async function harness() {
  const forwarded: string[] = [];
  const db = { prepare: (sql: string) => ({ bind: (..._values: unknown[]) => ({ first: async () => {
    if (sql.includes("SELECT status FROM orgs")) return { status: "active" };
    if (sql.includes("SELECT token_version FROM users")) return { token_version: 3 };
    return null;
  } }) }) };
  const billing = { fetch: vi.fn(async (request: Request) => { forwarded.push(new URL(request.url).pathname); return Response.json({ ok: true }); }) };
  const spaces = { fetch: vi.fn(async (request: Request) => { forwarded.push(new URL(request.url).pathname); return Response.json({ ok: true }); }) };
  const env = { ENVIRONMENT: "test", JWT_SECRET: secret, PLATFORM_SECRET: "synthetic-platform-secret", PLATFORM_DB: db,
    BILLING_WORKER: billing, SPACES_WORKER: spaces } as unknown as Env;
  const token = await signJwt({ sub: "synthetic-user", tid: "synthetic-tenant", email: "synthetic@example.invalid", role: "owner", scopes: [], tv: 3, billing_state: "inactive" }, secret);
  const request = (path: string, method = "GET") => worker.fetch(new Request(`https://router.test${path}`, { method, headers: { authorization: `Bearer ${token}` } }), env, {} as never);
  return { request, forwarded, billing, spaces };
}

describe("inactive subscription JWT routing", () => {
  it("allows the billing subscription route", async () => {
    const h = await harness();
    const response = await h.request("/v1/billing/subscription");
    expect(response.status, JSON.stringify(await response.clone().json())).toBe(200);
    expect(h.billing.fetch).toHaveBeenCalledTimes(1);
    expect(h.forwarded).toEqual(["/billing/subscription"]);
  });

  it.each(["/v1/builder/products", "/v1/billing/usage"]) ("denies %s before worker forwarding", async (path) => {
    const h = await harness();
    const response = await h.request(path);
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error_code: "subscription_inactive" });
    expect(h.forwarded).toEqual([]);
  });
});
