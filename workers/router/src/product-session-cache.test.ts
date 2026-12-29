import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "./env.js";
import worker from "./index.js";
import {
  PRODUCT_SESSION_CACHE_TTL_MS,
  PRODUCT_SESSION_SHARED_WAIT_MS,
  clearProductSessionCacheForTests,
  evictProductSessionToken,
  productSessionCacheKey,
  resolveProductSessionCached,
} from "./product-session-cache.js";

function environment() {
  let erasure: string | null = null;
  let tokenValid = true;
  const queries: string[] = [];
  const db = {
    prepare(sql: string) {
      return { bind(...args: unknown[]) {
        return { async first() {
          queries.push(sql);
          if (sql.includes("SELECT id FROM products WHERE id = ? AND status = 'active'")) return { id: args[0] };
          if (sql.includes("SELECT erasure_started_at FROM product_end_users")) return { erasure_started_at: erasure };
          if (sql.includes("SELECT status FROM orgs WHERE id = ?")) return { status: "active" };
          return null;
        } };
      } };
    },
  } as unknown as D1Database;
  const verifies: unknown[] = [];
  const forwarded: Request[] = [];
  const spaces = { fetch: vi.fn(async (request: Request) => {
    const path = new URL(request.url).pathname;
    if (path === "/internal/product-sessions/verify") {
      const body = await request.json() as { productId: string; endUserId: string; sessionToken: string };
      verifies.push(body);
      return tokenValid && body.sessionToken === "nps_session" && body.endUserId === "user-1"
        ? Response.json({ valid: true, tenant_id: "org-1" })
        : Response.json({ valid: false });
    }
    forwarded.push(request);
    return Response.json({ ok: true });
  }) };
  return {
    env: { ENVIRONMENT: "test", JWT_SECRET: "jwt", PLATFORM_SECRET: "secret", PLATFORM_DB: db, SPACES_WORKER: spaces } as unknown as Env,
    verifies, forwarded, queries,
    revokeToken() { tokenValid = false; },
    startErasure() { erasure = "2026-11-30 00:00:00"; },
  };
}

const call = (env: Env, token = "nps_session", user = "user-1", path = "/v1/spaces/product-1/customer-billing-status", method = "GET") =>
  worker.fetch(new Request(`https://router.test${path}`, {
    method, headers: { authorization: `Bearer ${token}`, "x-naelao-end-user-id": user },
  }), env, {} as never);

describe("Product session admission cache", () => {
  beforeEach(() => { clearProductSessionCacheForTests(); vi.useFakeTimers(); vi.setSystemTime(new Date("2026-11-30T12:00:00Z")); });
  afterEach(() => vi.useRealTimers());

  it("does not leave later requests stuck on a lookup whose request was cancelled", async () => {
    // A cancelled request's I/O never completes, so its shared promise never settles.
    const dead = resolveProductSessionCached("key", () => new Promise<string>(() => undefined), () => true);
    const resolve = vi.fn(async () => "mine");
    const waiters = [resolveProductSessionCached("key", resolve, () => true), resolveProductSessionCached("key", resolve, () => true)];
    await vi.advanceTimersByTimeAsync(PRODUCT_SESSION_SHARED_WAIT_MS);
    expect(await Promise.all(waiters)).toEqual(["mine", "mine"]);
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(await resolveProductSessionCached("key", resolve, () => true)).toBe("mine");
    expect(resolve).toHaveBeenCalledTimes(1);
    void dead;
  });

  it("does its own lookup when the shared one fails", async () => {
    const first = resolveProductSessionCached("key", async () => { throw new Error("cancelled"); }, () => true);
    const second = resolveProductSessionCached("key", async () => "mine", () => true);
    await expect(first).rejects.toThrow("cancelled");
    expect(await second).toBe("mine");
  });

  it("verifies once for repeated requests inside the TTL and forwards the same verified claims", async () => {
    const ctx = environment();
    expect((await call(ctx.env)).status).toBe(200);
    expect((await call(ctx.env)).status).toBe(200);
    expect(ctx.verifies).toHaveLength(1);
    expect(ctx.forwarded).toHaveLength(2);
    for (const request of ctx.forwarded) {
      expect(request.headers.get("x-naelao-tenant-id")).toBe("org-1");
      expect(request.headers.get("x-naelao-user-id")).toBe("user-1");
      expect(request.headers.get("x-naelao-role")).toBe("product_end_user");
    }
  });

  it("shares one resolution between concurrent requests", async () => {
    const ctx = environment();
    const responses = await Promise.all([call(ctx.env), call(ctx.env), call(ctx.env)]);
    expect(responses.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(ctx.verifies).toHaveLength(1);
  });

  it("re-verifies after the TTL so a revoked session stops working", async () => {
    const ctx = environment();
    expect((await call(ctx.env)).status).toBe(200);
    ctx.revokeToken();
    expect((await call(ctx.env)).status).toBe(200); // still inside the bounded window
    vi.advanceTimersByTime(PRODUCT_SESSION_CACHE_TTL_MS + 1);
    expect((await call(ctx.env)).status).toBe(401);
    expect(ctx.verifies).toHaveLength(2);
  });

  it("never caches a failed verification", async () => {
    const ctx = environment();
    expect((await call(ctx.env, "nps_wrong")).status).toBe(401);
    expect((await call(ctx.env, "nps_wrong")).status).toBe(401);
    expect(ctx.verifies).toHaveLength(2);
  });

  it("does not reuse one user's cached session for another user or token", async () => {
    const ctx = environment();
    expect((await call(ctx.env)).status).toBe(200);
    expect((await call(ctx.env, "nps_session", "user-2")).status).toBe(401);
    expect((await call(ctx.env, "nps_other")).status).toBe(401);
    expect(ctx.verifies).toHaveLength(3);
  });

  it("does not cache an account whose erasure has started", async () => {
    const ctx = environment();
    ctx.startErasure();
    expect((await call(ctx.env)).status).toBe(410);
    expect((await call(ctx.env)).status).toBe(410);
    expect(ctx.verifies).toHaveLength(2);
    expect((await call(ctx.env, "nps_session", "user-1", "/v1/spaces/product-1/product-users/me", "DELETE")).status).toBe(200);
  });

  it("evicts the token on logout so this isolate stops honoring it immediately", async () => {
    const ctx = environment();
    expect((await call(ctx.env)).status).toBe(200);
    ctx.revokeToken();
    await call(ctx.env, "nps_session", "user-1", "/v1/spaces/product-1/end-users/logout", "POST");
    expect((await call(ctx.env)).status).toBe(401);
  });

  it("resolves the product and space lookups together", async () => {
    const ctx = environment();
    await call(ctx.env);
    expect(ctx.queries.filter((sql) => sql.includes("FROM spaces WHERE id = ?"))).toHaveLength(1);
  });
});

describe("resolveProductSessionCached", () => {
  beforeEach(() => clearProductSessionCacheForTests());

  it("drops expired entries and honors the cacheable predicate", async () => {
    let clock = 1000;
    const now = () => clock;
    const resolve = vi.fn(async () => ({ n: 1 }));
    const key = await productSessionCacheKey("p", "u", "nps_x");
    await resolveProductSessionCached(key, resolve, () => true, now);
    clock += PRODUCT_SESSION_CACHE_TTL_MS - 1;
    await resolveProductSessionCached(key, resolve, () => true, now);
    expect(resolve).toHaveBeenCalledTimes(1);
    clock += 2;
    await resolveProductSessionCached(key, resolve, () => true, now);
    expect(resolve).toHaveBeenCalledTimes(2);
    await evictProductSessionToken("nps_x");
    await resolveProductSessionCached(key, resolve, () => false, now);
    await resolveProductSessionCached(key, resolve, () => false, now);
    expect(resolve).toHaveBeenCalledTimes(4);
  });

  it("does not poison the in-flight slot when a resolution throws", async () => {
    const key = await productSessionCacheKey("p", "u", "nps_y");
    await expect(resolveProductSessionCached(key, async () => { throw new Error("boom"); }, () => true)).rejects.toThrow("boom");
    expect(await resolveProductSessionCached(key, async () => "ok", () => true)).toBe("ok");
  });
});
