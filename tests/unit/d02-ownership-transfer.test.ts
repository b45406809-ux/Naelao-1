import { describe, it, expect, vi } from "vitest";
import { Hono } from "hono";
import { mintInternalToken } from "@naelao/http";
import spacesWorker, { type Env } from "../../workers/spaces/src/index.js";
import { registerOwnershipTransferRoutes, SPACE_OWNERSHIP_TRANSFER_DDL } from "../../workers/spaces/src/space-ownership-transfer.js";
import { PLATFORM_SCHEMA, sqliteD1 } from "../../workers/spaces/src/sqlite-d1-test-helpers.js";

// D02.M2.8 Space ownership transfer (offer, accept, cancel, 7-day expiry, audit, last-owner guard).
const secret = "d02-ownership-secret";

async function harness(members: Array<[string, string]>) {
  const { db, platform } = sqliteD1(PLATFORM_SCHEMA + SPACE_OWNERSHIP_TRANSFER_DDL);
  db.exec("INSERT INTO spaces (id,tenant_id,status) VALUES ('s1','t1','active')");
  for (const [id, role] of members) {
    db.prepare("INSERT INTO space_members (id,space_id,tenant_id,end_user_id,role) VALUES (?,?,?,?,?)").run(`m-${id}`, "s1", "t1", id, role);
  }
  const projector = vi.fn(async () => true);
  const app = new Hono<{ Bindings: Env }>();
  registerOwnershipTransferRoutes(app, projector);
  const env = { PLATFORM_DB: platform, PLATFORM_SECRET: secret } as unknown as Env;
  const call = async (method: string, path: string, actor: string, body?: unknown, role = "product_end_user") => app.request(
    `/spaces/s1/ownership-transfers${path}`,
    {
      method,
      headers: { "content-type": "application/json", "x-naelao-tenant-id": "t1", "x-naelao-user-id": actor,
        "x-naelao-role": role, "x-naelao-internal-token": await mintInternalToken(secret, "t1") },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
    env,
  );
  const roles = () => Object.fromEntries((db.prepare("SELECT end_user_id, role FROM space_members ORDER BY end_user_id").all() as Array<{ end_user_id: string; role: string }>)
    .map((r) => [r.end_user_id, r.role]));
  const owners = () => (db.prepare("SELECT COUNT(*) AS n FROM space_members WHERE role='owner' AND suspended_at IS NULL").get() as { n: number }).n;
  const audits = (type: string) => (db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE event_type=?").get(type) as { n: number }).n;
  return { db, call, projector, roles, owners, audits };
}

async function offerTo(h: Awaited<ReturnType<typeof harness>>, to = "bob") {
  const response = await h.call("POST", "", "owner-1", { to_end_user_id: to });
  return (await response.json()) as { id: string };
}

describe("D02.M2.8 ownership transfer: offer", () => {
  it("an owner offers ownership to an active member; the offer is pending and audited", async () => {
    const h = await harness([["owner-1", "owner"], ["bob", "member"]]);
    const response = await h.call("POST", "", "owner-1", { to_end_user_id: "bob" });
    expect(response.status).toBe(201);
    const body = (await response.json()) as { status: string; expires_at: string };
    expect(body.status).toBe("pending");
    const sevenDaysMs = Date.parse(body.expires_at) - Date.now();
    expect(sevenDaysMs).toBeGreaterThan(6.9 * 24 * 3600 * 1000);
    expect(sevenDaysMs).toBeLessThanOrEqual(7 * 24 * 3600 * 1000 + 1000);
    expect(h.audits("space_ownership_offered")).toBe(1);
  });

  it("an admin cannot offer ownership", async () => {
    const h = await harness([["owner-1", "owner"], ["admin-1", "admin"], ["bob", "member"]]);
    const response = await h.call("POST", "", "admin-1", { to_end_user_id: "bob" });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error_code: "owner_required" });
  });

  it("an owner cannot offer to themselves", async () => {
    const h = await harness([["owner-1", "owner"]]);
    expect((await h.call("POST", "", "owner-1", { to_end_user_id: "owner-1" })).status).toBe(400);
  });

  it("a suspended member or a non-member cannot be offered ownership", async () => {
    const h = await harness([["owner-1", "owner"], ["bob", "member"]]);
    h.db.exec("UPDATE space_members SET suspended_at='2026-12-01T00:00:00Z' WHERE end_user_id='bob'");
    expect((await h.call("POST", "", "owner-1", { to_end_user_id: "bob" })).status).toBe(404);
    expect((await h.call("POST", "", "owner-1", { to_end_user_id: "stranger" })).status).toBe(404);
  });

  it("only one pending offer exists per Space", async () => {
    const h = await harness([["owner-1", "owner"], ["bob", "member"], ["carol", "member"]]);
    expect((await h.call("POST", "", "owner-1", { to_end_user_id: "bob" })).status).toBe(201);
    const second = await h.call("POST", "", "owner-1", { to_end_user_id: "carol" });
    expect(second.status).toBe(409);
    expect(await second.json()).toEqual({ error_code: "transfer_already_pending" });
  });
});

describe("D02.M2.8 ownership transfer: accept", () => {
  it("the offeree accepts: they become owner, the offering owner steps down to admin, audited, projected", async () => {
    const h = await harness([["owner-1", "owner"], ["bob", "member"]]);
    const offer = await offerTo(h);
    const response = await h.call("POST", `/${offer.id}/accept`, "bob");
    expect(response.status).toBe(200);
    expect(h.roles()).toEqual({ bob: "owner", "owner-1": "admin" });
    expect(h.owners()).toBe(1);
    expect(h.audits("space_ownership_transferred")).toBe(1);
    expect(h.projector).toHaveBeenCalledWith(expect.anything(), "s1", "t1", "bob", "owner");
    expect(h.projector).toHaveBeenCalledWith(expect.anything(), "s1", "t1", "owner-1", "admin");
  });

  it("another member cannot accept the offer", async () => {
    const h = await harness([["owner-1", "owner"], ["bob", "member"], ["carol", "member"]]);
    const offer = await offerTo(h);
    const response = await h.call("POST", `/${offer.id}/accept`, "carol");
    expect(response.status).toBe(403);
    expect(h.roles()).toEqual({ bob: "member", carol: "member", "owner-1": "owner" });
  });

  it("an expired offer cannot be accepted", async () => {
    const h = await harness([["owner-1", "owner"], ["bob", "member"]]);
    const offer = await offerTo(h);
    h.db.exec("UPDATE space_ownership_transfers SET expires_at='2026-12-01T00:00:00Z'");
    const response = await h.call("POST", `/${offer.id}/accept`, "bob");
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error_code: "transfer_expired" });
    expect(h.roles()).toEqual({ bob: "member", "owner-1": "owner" });
  });

  it("an accept is refused when the offering owner is no longer an active owner, and nothing changes", async () => {
    const h = await harness([["owner-1", "owner"], ["bob", "member"]]);
    const offer = await offerTo(h);
    h.db.exec("UPDATE space_members SET suspended_at='2026-12-02T00:00:00Z' WHERE end_user_id='owner-1'");
    const response = await h.call("POST", `/${offer.id}/accept`, "bob");
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error_code: "offerer_not_owner" });
    expect(h.roles()).toEqual({ bob: "member", "owner-1": "owner" });
    expect(h.audits("space_ownership_transferred")).toBe(0);
  });

  it("an accepted offer cannot be accepted twice", async () => {
    const h = await harness([["owner-1", "owner"], ["bob", "member"]]);
    const offer = await offerTo(h);
    expect((await h.call("POST", `/${offer.id}/accept`, "bob")).status).toBe(200);
    const again = await h.call("POST", `/${offer.id}/accept`, "bob");
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({ error_code: "transfer_not_pending" });
  });
});

describe("D02.M2.8 ownership transfer: cancel and list", () => {
  it("the offering owner cancels a pending offer, which then cannot be accepted", async () => {
    const h = await harness([["owner-1", "owner"], ["bob", "member"]]);
    const offer = await offerTo(h);
    expect((await h.call("POST", `/${offer.id}/cancel`, "owner-1")).status).toBe(200);
    expect((await h.call("POST", `/${offer.id}/accept`, "bob")).status).toBe(409);
    expect(h.roles()).toEqual({ bob: "member", "owner-1": "owner" });
  });

  it("an owner or admin lists pending offers; a plain member cannot", async () => {
    const h = await harness([["owner-1", "owner"], ["admin-1", "admin"], ["bob", "member"]]);
    await offerTo(h);
    const listed = await h.call("GET", "", "admin-1");
    expect(listed.status).toBe(200);
    expect(((await listed.json()) as { data: unknown[] }).data).toHaveLength(1);
    expect((await h.call("GET", "", "bob")).status).toBe(403);
  });
});

describe("D02.M2.8 ownership transfer: wired into the spaces worker", () => {
  it("POST /spaces/:id/ownership-transfers is served by the worker entry point", async () => {
    const { db, platform } = sqliteD1(PLATFORM_SCHEMA + SPACE_OWNERSHIP_TRANSFER_DDL);
    db.exec("INSERT INTO spaces (id,tenant_id,status) VALUES ('s1','t1','active')");
    db.exec("INSERT INTO space_members (id,space_id,tenant_id,end_user_id,role) VALUES ('m1','s1','t1','owner-1','owner'),('m2','s1','t1','bob','member')");
    const env = { PLATFORM_DB: platform, PLATFORM_SECRET: secret } as never;
    const response = await spacesWorker.fetch(new Request("https://spaces.test/spaces/s1/ownership-transfers", {
      method: "POST",
      headers: { "content-type": "application/json", "x-naelao-tenant-id": "t1", "x-naelao-user-id": "owner-1",
        "x-naelao-role": "product_end_user", "x-naelao-internal-token": await mintInternalToken(secret, "t1") },
      body: JSON.stringify({ to_end_user_id: "bob" }),
    }), env);
    expect(response.status).toBe(201);
  });
});
