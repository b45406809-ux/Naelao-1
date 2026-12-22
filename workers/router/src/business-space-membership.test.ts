import { describe, expect, it, vi } from "vitest";
import app from "./index.js";

/** Space `shop` belongs to product `prod`; `olive` is its only member. */
function env() {
  const forwarded: string[] = [];
  const db = {
    prepare(sql: string) {
      let args: string[] = [];
      const statement = {
        bind: (...next: string[]) => { args = next; return statement; },
        first: async () => {
          if (sql.includes("FROM spaces s WHERE")) return args[2] === "shop" ? { product_id: "prod", member: args[0] === "olive" && args[1] === "t" ? 1 : 0 } : null;
          if (sql.includes("product_end_users")) return { erasure_started_at: null };
          if (sql.includes("FROM products")) return args[0] === "prod" ? { id: "prod" } : null;
          if (sql.includes("FROM spaces")) return args[0] === "shop" ? { tenant_id: "t", product_id: "prod" } : null;
          if (sql.includes("FROM orgs")) return { status: "active" };
          return null;
        },
        all: async () => ({ results: [] }),
      };
      return statement;
    },
  };
  const downstream = (name: string) => ({ fetch: vi.fn(async (request: Request) => {
    if (new URL(request.url).pathname === "/internal/product-sessions/verify") return Response.json({ valid: true, tenant_id: "t" });
    forwarded.push(`${name} ${new URL(request.url).pathname}`);
    return Response.json({ ok: true });
  }) });
  return {
    forwarded,
    bindings: {
      ENVIRONMENT: "staging", JWT_SECRET: "jwt-secret", PLATFORM_SECRET: "platform-secret", PLATFORM_DB: db,
      SPACES_WORKER: downstream("spaces"), AGENTS_WORKER: downstream("agents"),
      RATE_LIMIT_DO: { idFromName: () => "id", get: () => ({ fetch: async () => Response.json({ allowed: true, retry_after_ms: 0 }) }) },
    },
  };
}
const call = (bindings: unknown, path: string, user?: string, method = "GET") => app.fetch(new Request(`http://router${path}`, {
  method, headers: user ? { authorization: "Bearer nps_session", "x-naelao-end-user-id": user } : {},
}), bindings as never, { waitUntil: () => {}, passThroughOnException: () => {} } as never);

describe("D14-16 a business Space is for its members", () => {
  it.each(["container-installations", "models/catalog", "voice/stt-models", "subspace-route-proposals", "shell/manifest"])("closes %s to another product user", async (route) => {
    const h = env();
    const refused = await call(h.bindings, `/v1/spaces/shop/${route}`, "bob");
    expect([403, 404], await refused.clone().text()).toContain(refused.status);
    expect(h.forwarded).toEqual([]);
    const own = await call(h.bindings, `/v1/spaces/shop/${route}`, "olive");
    expect(own.status, await own.clone().text()).toBe(200);
  });
  it("hides a business manifest from a signed-out visitor, keeps the product's public, and lets an invitee redeem", async () => {
    const h = env();
    expect((await call(h.bindings, "/v1/spaces/shop/shell/manifest")).status).toBe(404);
    expect((await call(h.bindings, "/v1/spaces/prod/shell/manifest")).status).toBe(200);
    expect((await call(h.bindings, "/v1/spaces/shop/member-invitations/i1/redeem", "bob", "POST")).status).toBe(200);
  });
  it("accepts the session cookie for a member's manifest, and only for a member", async () => {
    const h = env();
    const cookie = (userId: string) => `__Host-naelao-desk=${btoa(JSON.stringify({ token: "nps_session", userId, productId: "prod", spaceId: "prod", expiresAt: new Date(Date.now() + 60_000).toISOString() }))}`;
    const ask = (userId: string) => app.fetch(new Request("http://router/v1/spaces/shop/shell/manifest", { headers: { cookie: cookie(userId) } }),
      h.bindings as never, { waitUntil: () => {}, passThroughOnException: () => {} } as never);
    expect((await ask("bob")).status).toBe(404);
    const own = await ask("olive");
    expect(own.status, await own.clone().text()).toBe(200);
  });
});
