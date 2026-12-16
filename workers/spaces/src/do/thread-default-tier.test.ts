import { describe, expect, it } from "vitest";
import { applyMigrations, type SqlStorage } from "@naelao/db";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { SpaceDO, SPACE_DO_MIGRATIONS } from "./SpaceDO.js";

// D04.M1.2 (A-D04-M1.2-1): a thread created without an explicit tier is owner-private, and the
// Space admin does not see it in the thread list.
function setup() {
  const storage = createDOStorage();
  applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, SPACE_DO_MIGRATIONS);
  const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "thread-default-tier-test" } as never);
  storage.sql.exec("INSERT INTO projects(id,space_id,name,visibility,status,default_agent_id,created_by,owner_user_id) VALUES('bot-a','s1','Bot A','private','active','agent','alice','alice')");
  storage.sql.exec("INSERT INTO project_members(project_id,user_id,role) VALUES('bot-a','alice','owner')");
  storage.sql.exec("INSERT INTO space_members(space_id,user_id,role) VALUES('s1','alice','member'),('s1','space-admin','admin')");
  const call = (method: string, path: string, body?: unknown) => space.fetch(new Request(`http://space${path}`, {
    method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
  }));
  return { call, storage };
}

describe("thread default tier is fail-closed (D04.M1.2)", () => {
  it("stores an untiered user thread as owner-private, not shared", async () => {
    const { call, storage } = setup();
    const created = await call("POST", "/threads", { id: "t-default", space_id: "s1", project_id: "bot-a", created_by: "alice" });
    expect(created.status).toBe(201);
    expect(storage.sql.exec("SELECT thread_tier, created_by FROM threads WHERE id='t-default'").toArray())
      .toEqual([{ thread_tier: "tier_4_scratchpad", created_by: "alice" }]);
  });

  it("gives a caller-less untiered thread to the bot owner", async () => {
    const { call, storage } = setup();
    const created = await call("POST", "/threads", { id: "t-api", space_id: "s1", project_id: "bot-a" });
    expect(created.status).toBe(201);
    expect(storage.sql.exec("SELECT thread_tier, created_by FROM threads WHERE id='t-api'").toArray())
      .toEqual([{ thread_tier: "tier_4_scratchpad", created_by: "alice" }]);
  });

  it("is invisible to the Space admin in the thread list, even when the bot itself is listed", async () => {
    const { call, storage } = setup();
    storage.sql.exec("UPDATE projects SET visibility='public' WHERE id='bot-a'");
    await call("POST", "/threads", { id: "t-default", space_id: "s1", project_id: "bot-a", created_by: "alice" });
    const adminResponse = await call("GET", "/threads?space_id=s1&project_id=bot-a&viewer_id=space-admin&space_manager=1");
    expect(adminResponse.status).toBe(200);
    const adminList = (await adminResponse.json()) as { data: Array<{ id: string }> };
    expect(adminList.data.map((t) => t.id)).not.toContain("t-default");
    const ownerList = (await (await call("GET", "/threads?space_id=s1&project_id=bot-a&viewer_id=alice")).json()) as { data: Array<{ id: string }> };
    expect(ownerList.data.map((t) => t.id)).toContain("t-default");
  });

  it("keeps an explicit shared tier shared", async () => {
    const { call, storage } = setup();
    await call("POST", "/threads", { id: "t-team", space_id: "s1", project_id: "bot-a", created_by: "alice", thread_tier: "tier_1_team" });
    expect(storage.sql.exec("SELECT thread_tier FROM threads WHERE id='t-team'").toArray()).toEqual([{ thread_tier: "tier_1_team" }]);
  });
});
