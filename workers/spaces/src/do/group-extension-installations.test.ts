import { describe, expect, it } from "vitest";
import { applyMigrations, type SqlStorage } from "@naelao/db";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { SpaceDO, SPACE_DO_MIGRATIONS } from "./SpaceDO.js";

function setup() {
  const storage = createDOStorage();
  applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, SPACE_DO_MIGRATIONS);
  const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "group-extension-test" } as never);
  for (const [id, owner] of [["host", "host-owner"], ["guest", "guest-owner"], ["outsider", "outsider-owner"]]) {
    storage.sql.exec("INSERT INTO projects(id,space_id,name,status,default_agent_id,created_by) VALUES(?,'s1',?,'active',?,?)", id, id, `${id}-agent`, owner);
    storage.sql.exec("INSERT INTO space_members(space_id,user_id,role) VALUES('s1',?,'member')", owner);
  }
  const call = (method: string, path: string, body?: unknown) => space.fetch(new Request(`http://space${path}`, {
    method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
  }));
  return { call, storage };
}

const input = (actor: string) => ({ actor_user_id: actor });
const listPath = (threadId: string, viewer: string) => `/groups/${threadId}/extensions?tenant_id=tenant-1&space_id=s1&viewer_id=${viewer}`;

describe("group-scoped first-party extension installations", () => {
  it("defaults the task board on, lets only the host install/remove, and scopes visibility to accepted members", async () => {
    const { call, storage } = setup();
    const created = await call("POST", "/groups", { space_id: "s1", tenant_id: "tenant-1", host_bot_id: "host", actor_user_id: "host-owner" });
    const { thread } = await created.json() as { thread: { id: string } };
    expect(storage.sql.exec<{ extension_id: string; status: string }>(
      "SELECT extension_id,status FROM bot_group_extension_installations WHERE group_thread_id=?", thread.id).toArray())
      .toEqual([{ extension_id: "ext_group_task_board", status: "active" }]);

    const inviteResponse = await call("POST", `/groups/${thread.id}/invites`, {
      actor_user_id: "host-owner", member_bot_id: "guest", requested_preset: "read_only",
    });
    const { data: invite } = await inviteResponse.json() as { data: { id: string } };
    expect((await call("POST", `/group-invitations/${invite.id}/accept`, input("guest-owner"))).status).toBe(200);

    const initial = await call("GET", listPath(thread.id, "guest-owner"));
    expect(initial.status).toBe(200);
    expect(await initial.json()).toMatchObject({
      catalog: [{ id: "ext_group_task_board", default_installed: true }, { id: "ext_group_leaderboard", default_installed: false }],
      installed: [{ extension_id: "ext_group_task_board", status: "active" }],
    });
    expect((await call("GET", listPath(thread.id, "outsider-owner"))).status).toBe(404);

    const guestInstall = await call("POST", `/groups/${thread.id}/extensions/ext_group_leaderboard/install`, input("guest-owner"));
    expect(guestInstall.status).toBe(403);
    const hostInstallPath = `/groups/${thread.id}/extensions/ext_group_leaderboard/install`;
    expect((await call("POST", hostInstallPath, input("host-owner"))).status).toBe(201);
    expect(await (await call("POST", hostInstallPath, input("host-owner"))).json()).toMatchObject({ replayed: true });

    const guestView = await call("GET", listPath(thread.id, "guest-owner"));
    expect(await guestView.json()).toMatchObject({ installed: [
      { extension_id: "ext_group_leaderboard", status: "active" },
      { extension_id: "ext_group_task_board", status: "active" },
    ] });
    expect((await call("POST", `/groups/${thread.id}/extensions/ext_unknown/install`, input("host-owner"))).status).toBe(404);

    storage.sql.exec(`INSERT INTO bot_group_board_tasks
      (task_id,tenant_id,space_id,group_thread_id,title,description,status,created_by_bot_id,claimed_by_bot_id,created_at,updated_at)
      VALUES('accepted-task','tenant-1','s1',?,'Accepted task','', 'accepted','host','guest','now','now')`, thread.id);
    const leaderboard = await call("GET", `/groups/${thread.id}/leaderboard?space_id=s1&viewer_id=guest-owner`);
    expect(leaderboard.status).toBe(200);
    const leaderboardBody = await leaderboard.json() as { data: Array<Record<string, unknown>> };
    expect(leaderboardBody.data).toEqual([{ bot_id: "guest", bot_name: "guest", accepted_tasks: 1 }]);
    expect(JSON.stringify(leaderboardBody)).not.toContain("owner_user_id");

    const removePath = `/groups/${thread.id}/extensions/ext_group_leaderboard/install`;
    expect((await call("DELETE", removePath, input("guest-owner"))).status).toBe(403);
    expect((await call("DELETE", removePath, input("host-owner"))).status).toBe(200);
    expect(await (await call("DELETE", removePath, input("host-owner"))).json()).toMatchObject({ replayed: true });
    expect((await call("GET", `/groups/${thread.id}/leaderboard?space_id=s1&viewer_id=guest-owner`)).status).toBe(404);
    expect(await (await call("GET", listPath(thread.id, "host-owner"))).json()).toMatchObject({
      installed: [{ extension_id: "ext_group_task_board", status: "active" }],
    });

    expect((await call("DELETE", `/groups/${thread.id}/extensions/ext_group_task_board/install`, input("host-owner"))).status).toBe(200);
    const boardResponse = await call("GET", `/groups/${thread.id}/board?tenant_id=tenant-1&space_id=s1&viewer_id=host-owner&bot_id=host`);
    expect(boardResponse.status).toBe(404);
    expect(await boardResponse.json()).toMatchObject({ error_code: "group_extension_not_installed" });

    await call("DELETE", `/groups/${thread.id}/members/guest`, input("host-owner"));
    expect((await call("GET", listPath(thread.id, "guest-owner"))).status).toBe(404);

    expect((await call("POST", `/groups/${thread.id}/extensions/ext_group_task_board/install`, input("host-owner"))).status).toBe(200);
    storage.sql.exec("DELETE FROM space_members WHERE space_id='s1' AND user_id='host-owner'");
    expect((await call("GET", listPath(thread.id, "host-owner"))).status).toBe(404);
    expect((await call("GET", `/groups/${thread.id}/board?tenant_id=tenant-1&space_id=s1&viewer_id=host-owner&bot_id=host`)).status).toBe(403);
  });
});
