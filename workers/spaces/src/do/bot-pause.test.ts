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

  it("makes legacy public and member grants inert for retired bot settings, automation, and new chats", async () => {
    const { call, storage } = setup();
    storage.sql.exec("UPDATE projects SET visibility='public' WHERE id='bot-a'");
    storage.sql.exec("INSERT INTO project_members(project_id,user_id,role) VALUES('bot-a','member-a','editor')");
    storage.sql.exec("INSERT INTO bot_legacy_share_retirements(space_id,retired_by,retired_at) VALUES('space-a','admin-a',?)", new Date().toISOString());

    expect((await call("GET", "/projects/bot-a?viewer_id=member-a")).status).toBe(404);
    expect((await call("GET", "/projects/bot-a?viewer_id=owner-a")).status).toBe(200);
    expect((await call("GET", "/projects/bot-a?viewer_id=admin-a&space_manager=1")).status).toBe(200);
    expect((await call("GET", "/projects/bot-a/automation-access?space_id=space-a&user_id=member-a&access=read")).status).toBe(403);
    expect((await call("GET", "/projects/bot-a/automation-access?space_id=space-a&user_id=owner-a&access=read")).status).toBe(200);
    expect(await (await call("GET", "/projects/bot-a/assistant-access?user_id=member-a")).json()).toMatchObject({ effective_role: null });
    expect(await (await call("GET", "/projects/bot-a/assistant-access?user_id=owner-a")).json()).toMatchObject({ effective_role: "owner" });
    expect((await call("POST", "/threads", { id: "former-member-chat", space_id: "space-a", project_id: "bot-a", created_by: "member-a" })).status).toBe(404);
    storage.sql.exec("INSERT INTO threads(id,space_id,project_id,title,status,thread_kind,created_by) VALUES('archived-owner-chat','space-a','bot-a','Archive','archived','primary','owner-a')");
    expect((await call("GET", "/threads/archived-owner-chat?viewer_id=member-a")).status).toBe(404);
    expect((await call("GET", "/threads/archived-owner-chat?viewer_id=owner-a")).status).toBe(200);
    const formerMemberList = await call("GET", "/threads?space_id=space-a&viewer_id=member-a");
    expect(((await formerMemberList.json()) as { data: Array<{ id: string }> }).data.map((thread) => thread.id)).not.toContain("archived-owner-chat");
  });
});
