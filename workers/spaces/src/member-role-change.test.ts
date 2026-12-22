import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { mintInternalToken } from "@naelao/http";
import type { Env } from "./index.js";
import { decideMemberRemoval, decideMemberRoleChange, registerMemberRemovalRoutes, registerMemberRoleRoutes } from "./member-role-change.js";
import { PLATFORM_SCHEMA, sqliteD1 } from "./sqlite-d1-test-helpers.js";

const secret = "member-role-test-secret";

describe("decideMemberRoleChange", () => {
  const base = { actorId: "a", targetId: "t", activeOwnerCount: 2 } as const;
  it("lets only an owner grant or remove the owner role", () => {
    expect(decideMemberRoleChange({ ...base, actorRole: "admin", targetRole: "member", newRole: "owner" }))
      .toEqual({ ok: false, status: 403, error_code: "owner_required_for_owner_change" });
    expect(decideMemberRoleChange({ ...base, actorRole: "admin", targetRole: "owner", newRole: "member" }))
      .toEqual({ ok: false, status: 403, error_code: "owner_required_for_owner_change" });
    expect(decideMemberRoleChange({ ...base, actorRole: "owner", targetRole: "member", newRole: "owner" })).toEqual({ ok: true, changed: true });
    expect(decideMemberRoleChange({ ...base, actorRole: "admin", targetRole: "member", newRole: "admin" })).toEqual({ ok: true, changed: true });
  });
  it("never leaves a Space without an owner", () => {
    expect(decideMemberRoleChange({ ...base, actorRole: "owner", targetRole: "owner", newRole: "admin", activeOwnerCount: 1 }))
      .toEqual({ ok: false, status: 409, error_code: "last_owner_required" });
    expect(decideMemberRoleChange({ actorId: "a", targetId: "a", actorRole: "owner", targetRole: "owner", newRole: "member", activeOwnerCount: 1 }))
      .toEqual({ ok: false, status: 409, error_code: "last_owner_required" });
  });
  it("refuses self-promotion and non-managers", () => {
    expect(decideMemberRoleChange({ actorId: "a", targetId: "a", actorRole: "admin", targetRole: "admin", newRole: "owner", activeOwnerCount: 1 }))
      .toMatchObject({ ok: false, status: 403 });
    expect(decideMemberRoleChange({ ...base, actorRole: "member", targetRole: "member", newRole: "admin" }))
      .toEqual({ ok: false, status: 403, error_code: "owner_or_admin_required" });
    expect(decideMemberRoleChange({ ...base, actorRole: "owner", targetRole: null, newRole: "admin" }))
      .toEqual({ ok: false, status: 404, error_code: "member_not_found" });
  });
});

// D1 also counts rows written by triggers in meta.changes; node:sqlite does not.
function countingTriggerWrites(platform: D1Database): D1Database {
  return { ...platform, prepare: (sql: string) => platform.prepare(sql), batch: async (statements: D1PreparedStatement[]) =>
    (await platform.batch(statements)).map((r) => ({ ...r, meta: { ...r.meta, changes: r.meta.changes ? r.meta.changes + 2 : 0 } })) } as D1Database;
}

async function harness(members: Array<[string, string]>, asD1 = false) {
  const { db, platform } = sqliteD1(PLATFORM_SCHEMA);
  db.exec("INSERT INTO spaces (id,tenant_id,status) VALUES ('s1','t1','active')");
  for (const [id, role] of members) {
    db.prepare("INSERT INTO space_members (id,space_id,tenant_id,end_user_id,role) VALUES (?,?,?,?,?)").run(`m-${id}`, "s1", "t1", id, role);
  }
  const app = new Hono<{ Bindings: Env }>();
  registerMemberRoleRoutes(app);
  registerMemberRemovalRoutes(app);
  const env = { PLATFORM_DB: asD1 ? countingTriggerWrites(platform) : platform, PLATFORM_SECRET: secret } as unknown as Env;
  const patch = async (actor: string, target: string, role: unknown) => app.request(`/spaces/s1/memberships/${target}`, {
    method: "PATCH",
    headers: { "content-type": "application/json", "x-naelao-tenant-id": "t1", "x-naelao-user-id": actor,
      "x-naelao-role": "product_end_user", "x-naelao-internal-token": await mintInternalToken(secret, "t1") },
    body: JSON.stringify({ role }),
  }, env);
  const act = async (method: "DELETE" | "POST", actor: string, target: string, suffix = "") => app.request(`/spaces/s1/memberships/${target}${suffix}`, {
    method,
    headers: { "x-naelao-tenant-id": "t1", "x-naelao-user-id": actor,
      "x-naelao-role": "product_end_user", "x-naelao-internal-token": await mintInternalToken(secret, "t1") },
  }, env);
  const suspendedOf = (id: string) => (db.prepare("SELECT suspended_at FROM space_members WHERE end_user_id=?").get(id) as { suspended_at: string | null } | undefined)?.suspended_at ?? null;
  const exists = (id: string) => db.prepare("SELECT 1 FROM space_members WHERE end_user_id=?").get(id) !== undefined;
  const roleOf = (id: string) => (db.prepare("SELECT role FROM space_members WHERE end_user_id=?").get(id) as { role: string }).role;
  const audits = () => db.prepare("SELECT event_type,actor_id,resource_id,event_data FROM audit_log").all() as Array<Record<string, string>>;
  return { patch, act, roleOf, suspendedOf, exists, audits };
}

describe("PATCH /spaces/:spaceId/memberships/:endUserId", () => {
  it("changes a role and writes one audit row", async () => {
    const h = await harness([["owner", "owner"], ["bob", "member"]]);
    const response = await h.patch("owner", "bob", "admin");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ end_user_id: "bob", role: "admin", changed: true });
    expect(h.roleOf("bob")).toBe("admin");
    expect(h.audits()).toEqual([expect.objectContaining({ event_type: "space_member_role_changed", actor_id: "owner", resource_id: "s1:bob" })]);
    expect(JSON.parse(h.audits()[0]!.event_data!)).toMatchObject({ from: "member", to: "admin" });
  });

  it("refuses an admin granting owner and keeps the row unchanged", async () => {
    const h = await harness([["owner", "owner"], ["adm", "admin"], ["bob", "member"]]);
    expect((await h.patch("adm", "bob", "owner")).status).toBe(403);
    expect((await h.patch("adm", "owner", "member")).status).toBe(403);
    expect(h.roleOf("bob")).toBe("member");
    expect(h.audits()).toEqual([]);
  });

  it("refuses demoting the last owner, but allows it once another owner exists", async () => {
    const h = await harness([["owner", "owner"], ["bob", "member"]]);
    const refused = await h.patch("owner", "owner", "admin");
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ error_code: "last_owner_required" });
    expect((await h.patch("owner", "bob", "owner")).status).toBe(200);
    expect((await h.patch("owner", "owner", "admin")).status).toBe(200);
    expect(h.roleOf("owner")).toBe("admin");
    expect(h.roleOf("bob")).toBe("owner");
  });

  it("refuses self-promotion, members, bad roles and non-product callers", async () => {
    const h = await harness([["owner", "owner"], ["adm", "admin"], ["bob", "member"]]);
    expect((await h.patch("adm", "adm", "owner")).status).toBe(403);
    expect((await h.patch("bob", "adm", "member")).status).toBe(403);
    expect((await h.patch("owner", "bob", "viewer")).status).toBe(400);
    expect((await h.patch("owner", "nobody", "admin")).status).toBe(404);
    expect(h.roleOf("adm")).toBe("admin");
  });

  it("returns unchanged without an audit row when the role is already set", async () => {
    const h = await harness([["owner", "owner"], ["bob", "member"]]);
    expect(await (await h.patch("owner", "bob", "member")).json()).toEqual({ end_user_id: "bob", role: "member", changed: false });
    expect(h.audits()).toEqual([]);
  });
});

describe("decideMemberRemoval", () => {
  const base = { actorId: "a", targetId: "t", activeOwnerCount: 2 } as const;
  it("lets owners and admins remove members but not owners unless owner", () => {
    expect(decideMemberRemoval({ ...base, actorRole: "admin", targetRole: "member" })).toEqual({ ok: true });
    expect(decideMemberRemoval({ ...base, actorRole: "admin", targetRole: "owner" }))
      .toEqual({ ok: false, status: 403, error_code: "owner_required_for_owner_change" });
    expect(decideMemberRemoval({ ...base, actorRole: "owner", targetRole: "owner" })).toEqual({ ok: true });
  });
  it("never removes or suspends the last active owner", () => {
    expect(decideMemberRemoval({ ...base, actorRole: "owner", targetRole: "owner", activeOwnerCount: 1 }))
      .toEqual({ ok: false, status: 409, error_code: "last_owner_required" });
  });
  it("refuses self-targeting and non-managers", () => {
    expect(decideMemberRemoval({ actorId: "a", targetId: "a", actorRole: "owner", targetRole: "owner", activeOwnerCount: 2 }))
      .toEqual({ ok: false, status: 403, error_code: "use_leave_route" });
    expect(decideMemberRemoval({ ...base, actorRole: "member", targetRole: "member" }))
      .toEqual({ ok: false, status: 403, error_code: "owner_or_admin_required" });
    expect(decideMemberRemoval({ ...base, actorRole: "owner", targetRole: null }))
      .toEqual({ ok: false, status: 404, error_code: "member_not_found" });
  });
});

describe("DELETE and suspend /spaces/:spaceId/memberships/:endUserId", () => {
  it("removes a member and writes one audit row", async () => {
    const h = await harness([["owner", "owner"], ["bob", "member"]]);
    const response = await h.act("DELETE", "owner", "bob");
    expect(response.status).toBe(200);
    expect(h.exists("bob")).toBe(false);
    expect(h.audits()).toEqual([expect.objectContaining({ event_type: "space_member_removed", actor_id: "owner", resource_id: "s1:bob" })]);
  });

  it("suspends a member, keeps the row, and is idempotent", async () => {
    const h = await harness([["owner", "owner"], ["bob", "member"]]);
    expect(await (await h.act("POST", "owner", "bob", "/suspend")).json()).toEqual({ end_user_id: "bob", suspended: true, changed: true });
    expect(h.suspendedOf("bob")).not.toBeNull();
    expect(await (await h.act("POST", "owner", "bob", "/suspend")).json()).toEqual({ end_user_id: "bob", suspended: true, changed: false });
    expect(h.audits().filter(a => a.event_type === "space_member_suspended")).toHaveLength(1);
  });

  it("refuses removing the last owner and leaves the row and audit untouched", async () => {
    const h = await harness([["owner", "owner"], ["bob", "member"]]);
    const refused = await h.act("DELETE", "bob", "owner");
    expect(refused.status).toBe(403);
    expect(h.exists("owner")).toBe(true);
    expect(h.audits()).toEqual([]);
  });

  it("lets an admin remove a member but not suspend an owner", async () => {
    const h = await harness([["owner", "owner"], ["adm", "admin"], ["bob", "member"]]);
    expect((await h.act("DELETE", "adm", "bob")).status).toBe(200);
    expect((await h.act("POST", "adm", "owner", "/suspend")).status).toBe(403);
    expect(h.suspendedOf("owner")).toBeNull();
  });

  it("refuses a self-targeting removal", async () => {
    const h = await harness([["owner", "owner"], ["bob", "member"]]);
    expect((await h.act("DELETE", "owner", "owner")).status).toBe(403);
    expect(h.exists("owner")).toBe(true);
  });
});

it("reports success when D1 counts trigger writes in the changed rows", async () => {
  const h = await harness([["o", "owner"], ["m", "member"]], true);
  expect((await h.patch("o", "m", "admin")).status).toBe(200);
  expect((await h.act("POST", "o", "m", "/suspend")).status).toBe(200);
  expect((await h.act("DELETE", "o", "m")).status).toBe(200);
  expect(h.exists("m")).toBe(false);
});
