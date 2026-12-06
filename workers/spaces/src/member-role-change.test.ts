import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { mintInternalToken } from "@naelao/http";
import type { Env } from "./index.js";
import { decideMemberRoleChange, registerMemberRoleRoutes } from "./member-role-change.js";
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

async function harness(members: Array<[string, string]>) {
  const { db, platform } = sqliteD1(PLATFORM_SCHEMA);
  db.exec("INSERT INTO spaces (id,tenant_id,status) VALUES ('s1','t1','active')");
  for (const [id, role] of members) {
    db.prepare("INSERT INTO space_members (id,space_id,tenant_id,end_user_id,role) VALUES (?,?,?,?,?)").run(`m-${id}`, "s1", "t1", id, role);
  }
  const app = new Hono<{ Bindings: Env }>();
  registerMemberRoleRoutes(app);
  const env = { PLATFORM_DB: platform, PLATFORM_SECRET: secret } as unknown as Env;
  const patch = async (actor: string, target: string, role: unknown) => app.request(`/spaces/s1/memberships/${target}`, {
    method: "PATCH",
    headers: { "content-type": "application/json", "x-naelao-tenant-id": "t1", "x-naelao-user-id": actor,
      "x-naelao-role": "product_end_user", "x-naelao-internal-token": await mintInternalToken(secret, "t1") },
    body: JSON.stringify({ role }),
  }, env);
  const roleOf = (id: string) => (db.prepare("SELECT role FROM space_members WHERE end_user_id=?").get(id) as { role: string }).role;
  const audits = () => db.prepare("SELECT event_type,actor_id,resource_id,event_data FROM audit_log").all() as Array<Record<string, string>>;
  return { patch, roleOf, audits };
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
