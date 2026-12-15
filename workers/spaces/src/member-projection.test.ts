import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { mintInternalToken } from "@naelao/http";
import type { Env } from "./index.js";
import { registerMemberRemovalRoutes, registerMemberRoleRoutes, type MemberProjector } from "./member-role-change.js";
import { PLATFORM_SCHEMA, sqliteD1 } from "./sqlite-d1-test-helpers.js";

const secret = "member-projection-secret";

async function harness(projector: MemberProjector) {
  const { db, platform } = sqliteD1(PLATFORM_SCHEMA);
  db.exec("INSERT INTO spaces (id,tenant_id,status) VALUES ('s1','t1','active')");
  for (const [id, role] of [["owner", "owner"], ["bob", "member"]] as const) {
    db.prepare("INSERT INTO space_members (id,space_id,tenant_id,end_user_id,role) VALUES (?,?,?,?,?)").run(`m-${id}`, "s1", "t1", id, role);
  }
  const app = new Hono<{ Bindings: Env }>();
  registerMemberRoleRoutes(app, projector);
  registerMemberRemovalRoutes(app, projector);
  const env = { PLATFORM_DB: platform, PLATFORM_SECRET: secret } as unknown as Env;
  const call = async (method: string, path: string, body?: unknown) => app.request(`/spaces/s1/memberships/${path}`, {
    method,
    headers: { "content-type": "application/json", "x-naelao-tenant-id": "t1", "x-naelao-user-id": "owner",
      "x-naelao-role": "product_end_user", "x-naelao-internal-token": await mintInternalToken(secret, "t1") },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }, env);
  return { call, db };
}

describe("Space DO projection of D1 membership changes", () => {
  it("projects a role change with the new role and reports it applied", async () => {
    const projector = vi.fn(async () => true);
    const h = await harness(projector);
    const response = await h.call("PATCH", "bob", { role: "admin" });
    expect(await response.json()).toEqual({ end_user_id: "bob", role: "admin", changed: true, projection: "applied" });
    expect(projector).toHaveBeenCalledWith(expect.anything(), "s1", "t1", "bob", "admin");
  });

  it("projects suspension and removal as a DO removal (null role)", async () => {
    const projector = vi.fn(async () => true);
    const h = await harness(projector);
    expect(await (await h.call("POST", "bob/suspend")).json()).toEqual({ end_user_id: "bob", suspended: true, changed: true, projection: "applied" });
    expect(projector).toHaveBeenLastCalledWith(expect.anything(), "s1", "t1", "bob", null);
  });

  it("reports pending when the DO projection fails, and keeps the D1 change", async () => {
    const h = await harness(vi.fn(async () => false));
    const response = await h.call("DELETE", "bob");
    expect(await response.json()).toEqual({ end_user_id: "bob", removed: true, projection: "pending" });
    expect(h.db.prepare("SELECT 1 FROM space_members WHERE end_user_id='bob'").get()).toBeUndefined();
  });
});
