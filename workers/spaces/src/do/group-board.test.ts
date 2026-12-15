import { describe, expect, it } from "vitest";
import { applyMigrations, type SqlStorage } from "@naelao/db";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { SpaceDO, SPACE_DO_MIGRATIONS } from "./SpaceDO.js";

function setup() {
  const storage = createDOStorage();
  applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, SPACE_DO_MIGRATIONS);
  const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "group-board-test" } as never);
  for (const [id, owner] of [["host", "host-owner"], ["guest", "guest-owner"], ["outsider", "outsider-owner"]]) {
    storage.sql.exec("INSERT INTO projects(id,space_id,name,status,default_agent_id,created_by) VALUES(?,'s1',?,'active',?,?)", id, id, `${id}-agent`, owner);
    storage.sql.exec("INSERT INTO project_members(project_id,user_id,role,assistant_mode,added_at) VALUES(?,?,'owner','inherit','2026-01-01T00:00:00.000Z')", id, owner);
    storage.sql.exec("INSERT INTO space_members(space_id,user_id,role) VALUES('s1',?,'member')", owner);
  }
  const call = (method: string, path: string, body?: unknown) => space.fetch(new Request(`http://space${path}`, {
    method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
  }));
  return { call, storage };
}

const input = (actor: string, bot: string, extra: Record<string, unknown> = {}) => ({
  tenant_id: "tenant-1", space_id: "s1", actor_user_id: actor, bot_id: bot, ...extra,
});

describe("group shared task board", () => {
  it("runs the host-created claim, submit, review and one-vote-per-bot lifecycle", async () => {
    const { call } = setup();
    const createdGroup = await call("POST", "/groups", { space_id: "s1", tenant_id: "tenant-1", host_bot_id: "host", actor_user_id: "host-owner" });
    const { thread } = await createdGroup.json() as { thread: { id: string } };
    const invite = await call("POST", `/groups/${thread.id}/invites`, { actor_user_id: "host-owner", member_bot_id: "guest", requested_preset: "full" });
    const { data: invitation } = await invite.json() as { data: { id: string } };
    expect((await call("POST", `/group-invitations/${invitation.id}/accept`, { actor_user_id: "guest-owner" })).status).toBe(200);

    const created = await call("POST", `/groups/${thread.id}/board`, input("host-owner", "host", { title: "Review draft", description: "Check the shared copy" }));
    expect(created.status).toBe(201);
    const { data: task } = await created.json() as { data: { task_id: string; status: string } };
    expect(task.status).toBe("open");
    expect((await call("POST", `/groups/${thread.id}/board/${task.task_id}/claim`, input("guest-owner", "guest"))).status).toBe(200);
    expect((await call("POST", `/groups/${thread.id}/board/${task.task_id}/submit`, input("guest-owner", "guest", { content: "Reviewed copy" }))).status).toBe(200);
    expect((await call("POST", `/groups/${thread.id}/board/${task.task_id}/review`, input("guest-owner", "guest", { decision: "accepted" }))).status).toBe(403);
    expect((await call("POST", `/groups/${thread.id}/board/${task.task_id}/review`, input("host-owner", "host", { decision: "accepted", notes: "Looks good" }))).status).toBe(200);
    const voted = await call("POST", `/groups/${thread.id}/board/${task.task_id}/vote`, input("guest-owner", "guest", { vote: "approve" }));
    expect(voted.status).toBe(200);
    expect((await call("POST", `/groups/${thread.id}/board/${task.task_id}/vote`, input("guest-owner", "guest", { vote: "reject" }))).status).toBe(409);
    const listed = await call("GET", `/groups/${thread.id}/board?tenant_id=tenant-1&space_id=s1&viewer_id=guest-owner&bot_id=guest`);
    expect(await listed.json()).toMatchObject({ data: [{ task_id: task.task_id, status: "accepted", claimed_by_bot_id: "guest", votes: [{ vote: "approve" }] }] });
  });

  it("rejects owner/bot mismatches, read-only guest writes, outsider access and cross-group task IDs", async () => {
    const { call } = setup();
    const createdGroup = await call("POST", "/groups", { space_id: "s1", tenant_id: "tenant-1", host_bot_id: "host", actor_user_id: "host-owner" });
    const { thread } = await createdGroup.json() as { thread: { id: string } };
    const invite = await call("POST", `/groups/${thread.id}/invites`, { actor_user_id: "host-owner", member_bot_id: "guest", requested_preset: "read_only" });
    const { data: invitation } = await invite.json() as { data: { id: string } };
    await call("POST", `/group-invitations/${invitation.id}/accept`, { actor_user_id: "guest-owner" });
    const taskResponse = await call("POST", `/groups/${thread.id}/board`, input("host-owner", "host", { title: "Task" }));
    const { data: task } = await taskResponse.json() as { data: { task_id: string } };
    expect((await call("GET", `/groups/${thread.id}/board?tenant_id=tenant-1&space_id=s1&viewer_id=guest-owner&bot_id=host`)).status).toBe(403);
    expect((await call("POST", `/groups/${thread.id}/board/${task.task_id}/claim`, input("guest-owner", "guest"))).status).toBe(403);
    expect((await call("GET", `/groups/${thread.id}/board?tenant_id=tenant-1&space_id=s1&viewer_id=outsider-owner&bot_id=outsider`)).status).toBe(403);
    expect((await call("POST", `/groups/${thread.id}/board/${task.task_id}/claim`, input("host-owner", "outsider"))).status).toBe(403);
    expect((await call("POST", `/groups/${thread.id}/board/not-in-this-group/claim`, input("host-owner", "host"))).status).toBe(404);
    const removed = await call("DELETE", `/groups/${thread.id}/members/guest`, { actor_user_id: "host-owner" });
    expect(removed.status).toBe(200);
    expect((await call("GET", `/groups/${thread.id}/board?tenant_id=tenant-1&space_id=s1&viewer_id=guest-owner&bot_id=guest`)).status).toBe(403);
  });

  it("does not treat shared-file or named-target access as task-board write access", async () => {
    const { call } = setup();
    for (const [requestedPreset, requestedTarget] of [["shared_files", undefined], ["edit_named_target", "website/homepage"]] as const) {
      const createdGroup = await call("POST", "/groups", { space_id: "s1", tenant_id: "tenant-1", host_bot_id: "host", actor_user_id: "host-owner" });
      const { thread } = await createdGroup.json() as { thread: { id: string } };
      const invite = await call("POST", `/groups/${thread.id}/invites`, { actor_user_id: "host-owner", member_bot_id: "guest",
        requested_preset: requestedPreset, ...(requestedTarget ? { requested_target: requestedTarget } : {}) });
      const { data: invitation } = await invite.json() as { data: { id: string } };
      expect((await call("POST", `/group-invitations/${invitation.id}/accept`, { actor_user_id: "guest-owner" })).status).toBe(200);
      const taskResponse = await call("POST", `/groups/${thread.id}/board`, input("host-owner", "host", { title: "Host task" }));
      const { data: task } = await taskResponse.json() as { data: { task_id: string } };
      expect((await call("POST", `/groups/${thread.id}/board/${task.task_id}/claim`, input("guest-owner", "guest"))).status).toBe(403);
    }
  });

  it("clamps group-board writes to the guest bot owner's current project grant", async () => {
    const { call, storage } = setup();
    const createdGroup = await call("POST", "/groups", { space_id: "s1", tenant_id: "tenant-1", host_bot_id: "host", actor_user_id: "host-owner" });
    const { thread } = await createdGroup.json() as { thread: { id: string } };
    const invite = await call("POST", `/groups/${thread.id}/invites`, { actor_user_id: "host-owner", member_bot_id: "guest", requested_preset: "full" });
    const { data: invitation } = await invite.json() as { data: { id: string } };
    expect((await call("POST", `/group-invitations/${invitation.id}/accept`, { actor_user_id: "guest-owner" })).status).toBe(200);
    const taskResponse = await call("POST", `/groups/${thread.id}/board`, input("host-owner", "host", { title: "Host task" }));
    const { data: task } = await taskResponse.json() as { data: { task_id: string } };

    storage.sql.exec("UPDATE project_members SET role='viewer' WHERE project_id='guest' AND user_id='guest-owner'");
    const claim = await call("POST", `/groups/${thread.id}/board/${task.task_id}/claim`, input("guest-owner", "guest"));
    expect(claim.status).toBe(403);
    expect(await claim.json()).toMatchObject({ error_code: "group_board_bot_grant_insufficient" });
  });
});
