import { describe, expect, it } from "vitest";
import { applyMigrations, type SqlStorage } from "@naelao/db";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { SpaceDO, SPACE_DO_MIGRATIONS } from "./SpaceDO.js";

function setup() {
  const storage = createDOStorage();
  applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, SPACE_DO_MIGRATIONS);
  const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "bot-transfer-test" } as never);
  for (const [id, ownerId] of [["bot-a", "owner-a"], ["bot-b", "owner-b"], ["bot-c", "owner-c"]]) {
    storage.sql.exec("INSERT INTO projects(id,space_id,name,visibility,status,default_agent_id,created_by,owner_user_id) VALUES(?, 'space-a', ?, 'private', 'active', 'agent', ?, ?)", id, id, ownerId, ownerId);
    storage.sql.exec("INSERT INTO project_members(project_id,user_id,role) VALUES(?,?,'owner')", id, ownerId);
    storage.sql.exec("INSERT INTO space_members(space_id,user_id,role) VALUES('space-a',?,'member')", ownerId);
  }
  const call = (method: string, path: string, body?: unknown) => space.fetch(new Request(`http://space${path}`, {
    method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
  }));
  return { call, storage };
}

describe("bot ownership transfer", () => {
  it("creates transfers only for the current owner and lists them only for the recipient", async () => {
    const { call, storage } = setup();
    const notOwner = await call("POST", "/projects/bot-a/ownership-transfers", { actor_user_id: "owner-b", recipient_user_id: "owner-c" });
    expect(notOwner.status).toBe(404);
    const missingMember = await call("POST", "/projects/bot-a/ownership-transfers", { actor_user_id: "owner-a", recipient_user_id: "outside" });
    expect(missingMember.status).toBe(409);

    storage.sql.exec("INSERT INTO project_members(project_id,user_id,role) VALUES('bot-a','owner-c','viewer')");
    const sharedBot = await call("POST", "/projects/bot-a/ownership-transfers", { actor_user_id: "owner-a", recipient_user_id: "owner-b" });
    expect(sharedBot.status).toBe(409);
    storage.sql.exec("DELETE FROM project_members WHERE project_id='bot-a' AND user_id='owner-c'");

    const created = await call("POST", "/projects/bot-a/ownership-transfers", { actor_user_id: "owner-a", recipient_user_id: "owner-b" });
    expect(created.status).toBe(201);
    const transferId = ((await created.json()) as { data: { id: string } }).data.id;
    expect(await (await call("GET", "/bot-ownership-transfers?viewer_id=owner-b")).json()).toMatchObject({ count: 1, data: [{ id: transferId, project_id: "bot-a", bot_name: "bot-a" }] });
    expect(await (await call("GET", "/bot-ownership-transfers?viewer_id=owner-a")).json()).toMatchObject({ count: 1, data: [{ id: transferId, direction: "outgoing", to_user_id: "owner-b" }] });
    expect(await (await call("GET", "/bot-ownership-transfers?viewer_id=owner-c")).json()).toMatchObject({ count: 0 });

    const wrongRecipient = await call("POST", `/bot-ownership-transfers/${transferId}/accept`, { actor_user_id: "owner-c" });
    expect(wrongRecipient.status).toBe(404);
    const declined = await call("POST", `/bot-ownership-transfers/${transferId}/decline`, { actor_user_id: "owner-b" });
    expect(declined.status).toBe(200);
    expect(storage.sql.exec("SELECT created_by FROM projects WHERE id='bot-a'").toArray()).toEqual([{ created_by: "owner-a" }]);
  });

  it("ignores inert legacy member rows when transferring an owner bot after Space retirement", async () => {
    const { call, storage } = setup();
    storage.sql.exec("INSERT INTO project_members(project_id,user_id,role) VALUES('bot-a','owner-c','editor')");
    storage.sql.exec("INSERT INTO bot_legacy_share_retirements(space_id,retired_by,retired_at) VALUES('space-a','owner-a',?)", new Date().toISOString());

    expect(await (await call("GET", "/projects/bot-a/assistant-access?user_id=owner-c")).json()).toMatchObject({ effective_role: null });
    const created = await call("POST", "/projects/bot-a/ownership-transfers", { actor_user_id: "owner-a", recipient_user_id: "owner-b" });
    expect(created.status).toBe(201);
    const transferId = ((await created.json()) as { data: { id: string } }).data.id;
    const accepted = await call("POST", `/bot-ownership-transfers/${transferId}/accept`, { actor_user_id: "owner-b" });
    expect(accepted.status).toBe(200);
    expect(storage.sql.exec("SELECT created_by FROM projects WHERE id='bot-a'").toArray()).toEqual([{ created_by: "owner-b" }]);
    expect(await (await call("GET", "/projects/bot-a/assistant-access?user_id=owner-a")).json()).toMatchObject({ effective_role: null });
    expect(await (await call("GET", "/projects/bot-a/assistant-access?user_id=owner-b")).json()).toMatchObject({ effective_role: "owner" });
  });

  it("atomically transfers ownership, revokes accepted guest grants, keeps host groups, and preserves private chat history", async () => {
    const { call, storage } = setup();
    const now = new Date().toISOString();
    storage.sql.exec("INSERT INTO bot_guest_model_policies(project_id,space_id,owner_user_id,guest_model_id,updated_at) VALUES('bot-a','space-a','owner-a','openrouter/provider/model',?)", now);
    storage.sql.exec("INSERT INTO bot_mention_policies(project_id,space_id,owner_user_id,policy,updated_at) VALUES('bot-a','space-a','owner-a','nobody',?)", now);
    storage.sql.exec("INSERT INTO threads(id,space_id,project_id,title,status,thread_kind,thread_tier,created_by,created_at,updated_at) VALUES('old-chat','space-a','bot-a','Private history','active','primary','tier_4_scratchpad','owner-a',?,?)", now, now);
    storage.sql.exec("INSERT INTO threads(id,space_id,project_id,title,status,thread_kind,thread_tier,created_at,updated_at) VALUES('host-group','space-a','bot-a','Host group','active','primary','tier_2_task',?,?)", now, now);
    storage.sql.exec("INSERT INTO threads(id,space_id,project_id,title,status,thread_kind,thread_tier,created_at,updated_at) VALUES('guest-group','space-a','bot-c','Guest group','active','primary','tier_2_task',?,?)", now, now);
    storage.sql.exec(`INSERT INTO bot_group_memberships(id,group_thread_id,space_id,member_bot_id,bot_owner_user_id,role,status,group_pool_enabled,created_at,updated_at)
      VALUES('host-member','host-group','space-a','bot-a','owner-a','host','accepted',1,?,?)`, now, now);
    storage.sql.exec(`INSERT INTO bot_group_memberships(id,group_thread_id,space_id,member_bot_id,bot_owner_user_id,role,status,requested_preset,accepted_preset,invited_by,accepted_at,created_at,updated_at)
      VALUES('host-guest','host-group','space-a','bot-c','owner-c','guest','accepted','read_only','read_only','owner-a',?,?,?)`, now, now, now);
    storage.sql.exec(`INSERT INTO bot_group_memberships(id,group_thread_id,space_id,member_bot_id,bot_owner_user_id,role,status,requested_preset,accepted_preset,invited_by,accepted_at,created_at,updated_at)
      VALUES('guest-member','guest-group','space-a','bot-c','owner-c','host','accepted',NULL,NULL,NULL,NULL,?,?)`, now, now);
    storage.sql.exec(`INSERT INTO bot_group_memberships(id,group_thread_id,space_id,member_bot_id,bot_owner_user_id,role,status,requested_preset,accepted_preset,invited_by,accepted_at,created_at,updated_at)
      VALUES('bot-a-guest','guest-group','space-a','bot-a','owner-a','guest','accepted','read_only','read_only','owner-c',?,?,?)`, now, now, now);

    expect((await call("GET", "/projects/bot-a/automation-access?space_id=space-a&user_id=owner-a")).status).toBe(200);
    expect((await call("GET", "/projects/bot-a/automation-access?space_id=space-a&user_id=owner-b")).status).toBe(403);
    const request = await call("POST", "/projects/bot-a/ownership-transfers", { actor_user_id: "owner-a", recipient_user_id: "owner-b" });
    const transferId = ((await request.json()) as { data: { id: string } }).data.id;
    expect((await call("GET", "/projects/bot-a/automation-access?space_id=space-a&user_id=owner-a")).status).toBe(200);
    expect((await call("GET", "/projects/bot-a/automation-access?space_id=space-a&user_id=owner-b")).status).toBe(403);
    const accepted = await call("POST", `/bot-ownership-transfers/${transferId}/accept`, { actor_user_id: "owner-b" });
    expect(accepted.status).toBe(200);
    expect((await call("GET", "/projects/bot-a/automation-access?space_id=space-a&user_id=owner-a")).status).toBe(403);
    expect((await call("GET", "/projects/bot-a/automation-access?space_id=space-a&user_id=owner-b")).status).toBe(200);
    expect(storage.sql.exec("SELECT created_by FROM projects WHERE id='bot-a'").toArray()).toEqual([{ created_by: "owner-b" }]);
    expect(storage.sql.exec("SELECT owner_user_id FROM projects WHERE id='bot-a'").toArray()).toEqual([{ owner_user_id: "owner-b" }]);
    expect(storage.sql.exec("SELECT user_id,role FROM project_members WHERE project_id='bot-a'").toArray()).toEqual([{ user_id: "owner-b", role: "owner" }]);
    expect(storage.sql.exec("SELECT owner_user_id FROM bot_guest_model_policies WHERE project_id='bot-a'").toArray()).toEqual([{ owner_user_id: "owner-b" }]);
    expect(storage.sql.exec("SELECT owner_user_id,policy FROM bot_mention_policies WHERE project_id='bot-a'").toArray()).toEqual([{ owner_user_id: "owner-b", policy: "nobody" }]);
    expect(storage.sql.exec("SELECT bot_owner_user_id,group_pool_enabled FROM bot_group_memberships WHERE id='host-member'").toArray()).toEqual([{ bot_owner_user_id: "owner-b", group_pool_enabled: 0 }]);
    expect(storage.sql.exec("SELECT status FROM bot_group_memberships WHERE id='bot-a-guest'").toArray()).toEqual([{ status: "removed" }]);

    expect((await call("GET", "/threads/old-chat?viewer_id=owner-a")).status).toBe(200);
    expect((await call("GET", "/threads/old-chat?viewer_id=owner-b")).status).toBe(404);
    const formerOwnerChats = await call("GET", "/threads?space_id=space-a&viewer_id=owner-a");
    expect(((await formerOwnerChats.json()) as { data: Array<{ id: string }> }).data.map((thread) => thread.id)).toContain("old-chat");
    const incomingOwnerChats = await call("GET", "/threads?space_id=space-a&viewer_id=owner-b");
    expect(((await incomingOwnerChats.json()) as { data: Array<{ id: string }> }).data.map((thread) => thread.id)).not.toContain("old-chat");
  });
});
