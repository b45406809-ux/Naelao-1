import { describe, expect, it } from "vitest";
import { mintInternalToken } from "@naelao/http";
import worker from "./index.js";

/**
 * Stream-ticket issue/consume run on every chat turn. The handlers overlap their independent D1/KV
 * reads, so these tests pin both the behaviour (membership 403 before session 401, single-use burn,
 * revoked/suspended users cannot redeem) and the overlap itself (reads are in flight together).
 */
function testEnv(opts: { member?: boolean; generation?: number | null; spaceIsProduct?: boolean } = {}) {
  const member = opts.member ?? true;
  let generation: number | null = opts.generation === undefined ? 3 : opts.generation;
  const kv = new Map<string, string>();
  const order: string[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const lag = async <T>(label: string, value: T): Promise<T> => {
    order.push(`start:${label}`);
    inFlight += 1; maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((resolve) => setTimeout(resolve, 15));
    inFlight -= 1; order.push(`end:${label}`);
    return value;
  };
  const PLATFORM_DB = {
    prepare(sql: string) {
      return { bind(...values: unknown[]) {
        return { async first() {
          if (sql.includes("JOIN space_members sm")) return lag("membership", member ? { role: "member" } : null);
          if (sql.includes("SELECT id, tenant_id FROM products WHERE id = ? AND status = 'active'")) {
            if (values[0] === "product-a") return lag("space-product", { id: "product-a", tenant_id: "tenant-a" });
            return lag("product", opts.spaceIsProduct ? { id: values[0], tenant_id: "tenant-a" } : null);
          }
          if (sql.includes("SELECT tenant_id, product_id FROM spaces WHERE id = ?"))
            return lag("space", opts.spaceIsProduct ? null : { tenant_id: "tenant-a", product_id: "product-a" });
          if (sql.includes("u.security_generation")) return lag("generation", generation === null ? null : { security_generation: generation });
          return null;
        } };
      } };
    },
  } as unknown as D1Database;
  const NAELAO_CONFIG_KV = {
    async put(key: string, value: string) { kv.set(key, value); },
    async get(key: string) { return kv.get(key) ?? null; },
    async delete(key: string) { order.push("kv-delete"); await new Promise((resolve) => setTimeout(resolve, 15)); kv.delete(key); },
  };
  return {
    env: { ENVIRONMENT: "test", PLATFORM_SECRET: "secret", PLATFORM_DB, NAELAO_CONFIG_KV } as never,
    kv, order, setGeneration(value: number | null) { generation = value; },
    get maxInFlight() { return maxInFlight; },
  };
}

async function issue(env: never, spaceId = "business-a", role = "product_end_user") {
  return worker.fetch(new Request(`https://spaces.test/spaces/${spaceId}/sessions/stream-ticket`, {
    method: "POST",
    headers: {
      "x-naelao-tenant-id": "tenant-a", "x-naelao-user-id": "user-a", "x-naelao-role": role,
      "x-naelao-internal-token": await mintInternalToken("secret", "tenant-a"),
    },
  }), env, { waitUntil() {}, passThroughException() {} } as never);
}

async function consume(env: never, ticket: string, productId = "business-a") {
  return worker.fetch(new Request("https://spaces.test/internal/stream-tickets/consume", {
    method: "POST",
    headers: { "x-naelao-platform-secret": "secret", "content-type": "application/json" },
    body: JSON.stringify({ productId, endUserId: "user-a", ticket }),
  }), env, { waitUntil() {}, passThroughException() {} } as never);
}

describe("stream ticket issuance", () => {
  it("issues a ticket carrying the resource tenant and current security generation", async () => {
    const ctx = testEnv();
    const response = await issue(ctx.env);
    expect(response.status).toBe(200);
    const { ticket } = await response.json() as { ticket: string };
    expect(JSON.parse(ctx.kv.get(`stream-ticket:business-a:user-a:${ticket}`)!)).toEqual({ tenant_id: "tenant-a", security_generation: 3 });
  });

  it("overlaps the membership check with the product scope reads", async () => {
    const ctx = testEnv();
    await issue(ctx.env);
    expect(ctx.maxInFlight).toBeGreaterThan(1);
    expect(ctx.order.indexOf("start:space")).toBeLessThan(ctx.order.indexOf("end:membership"));
  });

  it("still answers 403 for a non-member before any session error", async () => {
    const ctx = testEnv({ member: false, generation: null });
    const response = await issue(ctx.env);
    expect(response.status).toBe(403);
    expect(ctx.kv.size).toBe(0);
  });

  it("answers 401 and stores nothing when the product user is not active", async () => {
    const ctx = testEnv({ generation: null });
    const response = await issue(ctx.env);
    expect(response.status).toBe(401);
    expect(ctx.kv.size).toBe(0);
  });

  it("refuses non-product callers", async () => {
    const ctx = testEnv();
    expect((await issue(ctx.env, "business-a", "owner")).status).toBe(403);
  });
});

describe("stream ticket redemption", () => {
  it("redeems once: valid the first time, burned afterwards", async () => {
    const ctx = testEnv();
    const { ticket } = await (await issue(ctx.env)).json() as { ticket: string };
    expect(await (await consume(ctx.env, ticket)).json()).toEqual({ valid: true, tenant_id: "tenant-a" });
    expect(ctx.kv.size).toBe(0);
    expect(await (await consume(ctx.env, ticket)).json()).toEqual({ valid: false });
  });

  it("burns the ticket even when the user was suspended after issue, and does not redeem", async () => {
    const ctx = testEnv();
    const { ticket } = await (await issue(ctx.env)).json() as { ticket: string };
    ctx.setGeneration(null);
    expect(await (await consume(ctx.env, ticket)).json()).toEqual({ valid: false });
    expect(ctx.kv.size).toBe(0);
  });

  it("rejects a ticket whose security generation has advanced", async () => {
    const ctx = testEnv();
    const { ticket } = await (await issue(ctx.env)).json() as { ticket: string };
    ctx.setGeneration(4);
    expect(await (await consume(ctx.env, ticket)).json()).toEqual({ valid: false });
  });

  it("overlaps the ticket burn with the product lookup", async () => {
    const ctx = testEnv();
    const { ticket } = await (await issue(ctx.env)).json() as { ticket: string };
    ctx.order.length = 0;
    await consume(ctx.env, ticket);
    expect(ctx.order.indexOf("start:space")).toBeLessThan(ctx.order.indexOf("end:product") + 1);
    expect(ctx.order.indexOf("kv-delete")).toBeLessThan(ctx.order.indexOf("end:space"));
  });
});
