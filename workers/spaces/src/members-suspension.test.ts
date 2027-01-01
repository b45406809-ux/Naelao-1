import { describe, expect, it, vi } from "vitest";
import { mintInternalToken } from "@naelao/http";
import worker from "./index.js";

const secret = "members-suspension-test-secret";

function harness(active: boolean) {
  const doFetch = vi.fn(async () => Response.json({ data: [{ user_id: "owner-a", role: "owner" }] }));
  const get = vi.fn(() => ({ fetch: doFetch }));
  return {
    env: {
      PLATFORM_SECRET: secret,
      PLATFORM_DB: { prepare: vi.fn(() => ({ bind: vi.fn(() => ({ first: async () => active ? { id: "space-a" } : null })) })) },
      SPACE_DO: { idFromName: vi.fn(value => value), get },
    } as never,
    get,
    doFetch,
  };
}

async function request() {
  return new Request("https://spaces.test/spaces/space-a/members", {
    headers: { "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": await mintInternalToken(secret, "tenant-a") },
  });
}

describe("Space member lookup suspension boundary", () => {
  it("blocks member lookups before SpaceDO access for inactive tenant or Space", async () => {
    const h = harness(false);
    const response = await worker.fetch(await request(), h.env, { waitUntil: vi.fn() } as never);
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error_code: "tenant_suspended" });
    expect(h.get).not.toHaveBeenCalled();
  });

  it("forwards internal member lookups for an active tenant and Space", async () => {
    const h = harness(true);
    const response = await worker.fetch(await request(), h.env, { waitUntil: vi.fn() } as never);
    expect(response.status).toBe(200);
    expect(h.doFetch).toHaveBeenCalledOnce();
  });

  it("lets the provisioner seed the owner membership (POST) while the Space is still provisioning", async () => {
    const binds: unknown[][] = [];
    const doFetch = vi.fn(async () => Response.json({ ok: true }, { status: 201 }));
    const env = {
      PLATFORM_SECRET: secret,
      PLATFORM_DB: { prepare: vi.fn(() => ({ bind: vi.fn((...a: unknown[]) => { binds.push(a); return { first: async () => ({ id: "space-a" }) }; }) })) },
      SPACE_DO: { idFromName: vi.fn(v => v), get: vi.fn(() => ({ fetch: doFetch })) },
    } as never;
    const req = new Request("https://spaces.test/spaces/space-a/members", {
      method: "POST",
      headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": await mintInternalToken(secret, "tenant-a") },
      body: JSON.stringify({ space_id: "space-a", user_id: "u", role: "owner" }),
    });
    expect((await worker.fetch(req, env, { waitUntil: vi.fn() } as never)).status).toBe(201);
    expect(binds[0]).toEqual(["space-a", "tenant-a", 1, 0]);
    await worker.fetch(await request(), env, { waitUntil: vi.fn() } as never);
    expect(binds[1]).toEqual(["space-a", "tenant-a", 0, 0]);
  });
});
