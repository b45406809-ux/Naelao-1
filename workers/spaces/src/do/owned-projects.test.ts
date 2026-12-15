import { describe, expect, it } from "vitest";
import { applyMigrations, type SqlStorage } from "@naelao/db";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { SpaceDO, SPACE_DO_MIGRATIONS } from "./SpaceDO.js";

function harness() {
  const storage = createDOStorage();
  applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, SPACE_DO_MIGRATIONS);
  const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "owned-projects-secret" } as never);
  const sql = storage.sql as unknown as { exec(query: string, ...bindings: unknown[]): unknown };
  const project = (id: string, name: string, status: string) =>
    sql.exec("INSERT INTO projects (id, space_id, name, status) VALUES (?, 's1', ?, ?)", id, name, status);
  const member = (projectId: string, userId: string, role: string) =>
    sql.exec("INSERT INTO project_members (project_id, user_id, role) VALUES (?, ?, ?)", projectId, userId, role);
  const owned = async (userId: string) => {
    const response = await space.fetch(new Request(`http://space-do/members/${userId}/owned-projects?space_id=s1`, { method: "GET" }));
    return { status: response.status, body: await response.json() as { projects: Array<{ id: string; name: string }> } };
  };
  return { project, member, owned };
}

describe("GET /members/:userId/owned-projects", () => {
  it("lists only active projects the member owns", async () => {
    const h = harness();
    h.project("p1", "Support bot", "active");
    h.project("p2", "Archived bot", "archived");
    h.project("p3", "Shared bot", "active");
    h.member("p1", "bob", "owner");
    h.member("p2", "bob", "owner");
    h.member("p3", "bob", "editor");
    h.member("p3", "alice", "owner");
    const result = await h.owned("bob");
    expect(result.status).toBe(200);
    expect(result.body).toEqual({ projects: [{ id: "p1", name: "Support bot" }] });
  });

  it("returns an empty list for a member who owns nothing", async () => {
    const h = harness();
    h.project("p1", "Support bot", "active");
    h.member("p1", "alice", "owner");
    expect((await h.owned("bob")).body).toEqual({ projects: [] });
  });
});
