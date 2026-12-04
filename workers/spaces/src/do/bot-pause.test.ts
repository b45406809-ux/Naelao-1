import { describe, expect, it } from "vitest";
import { applyMigrations, type SqlStorage } from "@naelao/db";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { SpaceDO, SPACE_DO_MIGRATIONS } from "./SpaceDO.js";

function setup() {
  const storage = createDOStorage();
  applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, SPACE_DO_MIGRATIONS);
  const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "bot-pause-test" } as never);
  storage.sql.exec("INSERT INTO projects(id,space_id,name,visibility,status,created_by) VALUES('bot-a','space-a','Support','private','active','owner-a')");
  storage.sql.exec("INSERT INTO space_members(space_id,user_id,role) VALUES('space-a','owner-a','member'),('space-a','admin-a','admin'),('space-a','member-a','member')");
  storage.sql.exec("INSERT INTO project_members(project_id,user_id,role) VALUES('bot-a','owner-a','owner')");
  const call = (method: string, path: string, body?: unknown) => space.fetch(new Request(`http://space${path}`, {
    method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
  }));
  return { call, storage };
}

describe("bot pause", () => {
  it("lets the owner and Space admin pause and resume without archiving the bot", async () => {
    const { call, storage } = setup();
    const ownerPause = await call("POST", "/projects/bot-a/bot-pause", { actor_user_id: "owner-a", paused: true });
    expect(ownerPause.status).toBe(200);
    expect(await ownerPause.json()).toMatchObject({ bot_paused: true, bot_paused_by: "owner-a" });
    expect(storage.sql.exec("SELECT status,bot_paused FROM projects WHERE id='bot-a'").toArray()).toEqual([{ status: "active", bot_paused: 1 }]);

    const adminResume = await call("POST", "/projects/bot-a/bot-pause", { actor_user_id: "admin-a", paused: false });
    expect(adminResume.status).toBe(200);
    expect(await adminResume.json()).toMatchObject({ bot_paused: false, bot_paused_at: null, bot_paused_by: null });
    const ownerResume = await call("POST", "/projects/bot-a/bot-pause", { actor_user_id: "owner-a", paused: false });
    expect(ownerResume.status).toBe(200);
  });

  it("rejects ordinary Space members and exposes pause permission only to the owner/admin", async () => {
    const { call } = setup();
    const denied = await call("POST", "/projects/bot-a/bot-pause", { actor_user_id: "member-a", paused: true });
    expect(denied.status).toBe(403);
    const ownerView = await (await call("GET", "/projects/bot-a?viewer_id=owner-a")).json();
    const adminView = await (await call("GET", "/projects/bot-a?viewer_id=admin-a")).json();
    const memberViewResponse = await call("GET", "/projects/bot-a?viewer_id=member-a");
    expect(ownerView).toMatchObject({ viewer_can_pause: true, bot_paused: 0 });
    expect(adminView).toMatchObject({ viewer_can_pause: true });
    expect(memberViewResponse.status).toBe(404);
    expect(await memberViewResponse.json()).toMatchObject({ error_code: "not_found" });
  });
});
