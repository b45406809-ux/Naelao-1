import { describe, expect, it } from "vitest";
import { applyMigrations, queryAll, type SqlStorage } from "@naelao/db";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { SpaceDO, SPACE_DO_MIGRATIONS } from "./SpaceDO.js";

function setup() {
  const storage = createDOStorage();
  applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, SPACE_DO_MIGRATIONS);
  const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "group-test" } as never);
  for (const id of ["p1", "p2", "p3", "p4", "p5", "p6"]) {
    const ownerId = `owner-${id}`;
    storage.sql.exec("INSERT INTO projects(id,space_id,name,visibility,status,default_agent_id,created_by) VALUES(?,?,?,'public','active',?,?)", id, "s1", id.toUpperCase(), `bot-${id}`, ownerId);
    storage.sql.exec("INSERT INTO space_members(space_id,user_id,role) VALUES('s1',?,'member')", ownerId);
    storage.sql.exec("INSERT INTO project_members(project_id,user_id,role) VALUES(?,?,'owner')", id, ownerId);
  }
  storage.sql.exec("INSERT INTO projects(id,space_id,name,visibility,status) VALUES('nobot','s1','NoBot','public','active')");
  storage.sql.exec("INSERT INTO projects(id,space_id,name,visibility,status,default_agent_id) VALUES('other','s2','Other','public','active','x')");
  storage.sql.exec("INSERT INTO projects(id,space_id,name,visibility,status,default_agent_id) VALUES('arch','s1','Arch','public','archived','x')");
  const call = (method: string, path: string, body?: unknown) =>
    space.fetch(new Request(`http://space${path}`, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined }));
  return { call, storage };
}

type T = { id: string; project_id: string; group_project_ids: string[] | null };

describe("starting or messaging another agent", () => {
  it("allows only an agent the bot lists and the person can open", async () => {
    const { call, storage } = setup();
    storage.sql.exec("UPDATE projects SET private_to_owner=1 WHERE id='p2'");
    storage.sql.exec("UPDATE projects SET visibility='private' WHERE id='p3'");
    const may = async (project: string, agent: string, user: string) =>
      (await (await call("GET", `/agent-use?project_id=${project}&agent_id=${agent}&user_id=${user}`)).json() as { allowed: boolean }).allowed;
    // Another person's own bot, and a private bot they are not in.
    expect(await may("p1", "bot-p2", "owner-p1")).toBe(false);
    expect(await may("p1", "bot-p3", "owner-p1")).toBe(false);
    // Their own bot, a bot shared with the Space, a helper that belongs to no bot, and the owner of the private one.
    expect(await may("p1", "bot-p1", "owner-p1")).toBe(true);
    expect(await may("p1", "bot-p4", "owner-p1")).toBe(true);
    expect(await may("p1", "my-helper", "owner-p1")).toBe(true);
    expect(await may("p2", "bot-p2", "owner-p2")).toBe(true);
    // A member of a private bot reaches it.
    storage.sql.exec("INSERT INTO project_members(project_id,user_id,role) VALUES('p3','owner-p1','viewer')");
    expect(await may("p1", "bot-p3", "owner-p1")).toBe(true);
    // Nobody known reaches open bots only.
    expect(await may("p1", "bot-p4", "")).toBe(true);
    expect(await may("p1", "bot-p2", "")).toBe(false);
    // A bot's helper list narrows it, and an unknown bot is refused.
    storage.sql.exec(`UPDATE projects SET allowed_agent_ids='["my-helper"]' WHERE id='p1'`);
    expect(await may("p1", "bot-p4", "owner-p1")).toBe(false);
    expect(await may("p1", "my-helper", "owner-p1")).toBe(true);
    expect(await may("missing", "my-helper", "owner-p1")).toBe(false);
    expect(await may("p1", "naelao-agent", "owner-p1")).toBe(true);
  });
});

describe("group threads", () => {
  it("lists only bot identity metadata for current Space members so owners can invite private bots", async () => {
    const { call, storage } = setup();
    storage.sql.exec("UPDATE projects SET visibility='private' WHERE id='p2'");
    const denied = await call("GET", "/group-bots?space_id=s1&viewer_id=outsider");
    expect(denied.status).toBe(403);
    const response = await call("GET", "/group-bots?space_id=s1&viewer_id=owner-p1");
    const payload = await response.json() as { data: Array<Record<string, unknown>>; count: number };
    expect(payload.count).toBe(6);
    expect(payload.data.find((bot) => bot.id === "p2")).toEqual({ id: "p2", name: "P2", agent_id: "bot-p2", owned_by_viewer: false, role: null });
    expect(payload.data.find((bot) => bot.id === "p1")).toMatchObject({ owned_by_viewer: true });
    expect(payload.data.some((bot) => bot.id === "nobot" || bot.id === "arch")).toBe(false);
    expect(payload.data.every((bot) => !("created_by" in bot) && !("visibility" in bot) && !("files" in bot))).toBe(true);
  });

  it("treats bots hired by a member as group candidates so the owner can create a group and invite them", async () => {
    const { call, storage } = setup();
    storage.sql.exec("INSERT INTO space_members(space_id,user_id,role) VALUES('s1','hirer','member')");
    const hire = async (name: string) => {
      const response = await call("POST", "/projects", { space_id: "s1", name, created_by: "hirer" });
      expect(response.status).toBe(201);
      const project = await response.json() as { id: string; default_agent_id: string | null };
      expect(project.default_agent_id).toBe("naelao-agent");
      return project.id;
    };
    const host = await hire("Writer");
    const guest = await hire("Researcher");
    const system = await call("POST", "/projects", { space_id: "s1", name: "Products", system_caller: true });
    expect((await system.json() as { default_agent_id: string | null }).default_agent_id).toBeNull();
    const candidates = await (await call("GET", "/group-bots?space_id=s1&viewer_id=hirer")).json() as { data: Array<{ id: string; owned_by_viewer: boolean }> };
    expect(candidates.data.filter((bot) => bot.owned_by_viewer).map((bot) => bot.id).sort()).toEqual([host, guest].sort());
    const group = await call("POST", "/groups", { space_id: "s1", tenant_id: "t", host_bot_id: host, actor_user_id: "hirer", title: "Team" });
    expect(group.status).toBe(201);
    const { thread } = await group.json() as { thread: { id: string } };
    const invite = await call("POST", `/groups/${thread.id}/invites`, { actor_user_id: "hirer", member_bot_id: guest, requested_preset: "read_only" });
    expect(invite.status).toBe(201);
  });

  it("creates a group owned by the first project and lists it under every member without duplicates", async () => {
    const { call } = setup();
    const created = await call("POST", "/threads", { id: "t1", space_id: "s1", group_project_ids: ["p2", "p1"] });
    expect(created.status).toBe(201);
    expect(await created.json()).toMatchObject({ project_id: "p2", group_project_ids: ["p2", "p1"] });
    const got = (await (await call("GET", "/threads/t1?space_manager=1")).json()) as T;
    expect(got.group_project_ids).toEqual(["p2", "p1"]);
    const plain = await call("POST", "/threads", { id: "t2", space_id: "s1", project_id: "p3", created_by: "owner-p3", thread_tier: "tier_2_task" });
    expect(((await plain.json()) as T).group_project_ids).toBeNull();
    for (const pid of ["p1", "p2"]) {
      const list = (await (await call("GET", `/threads?space_id=s1&project_id=${pid}&space_manager=1`)).json()) as { data: T[] };
      expect(list.data.filter((t) => t.id === "t1")).toHaveLength(1);
      expect(list.data.find((t) => t.id === "t1")?.group_project_ids).toEqual(["p2", "p1"]);
    }
    const p3 = (await (await call("GET", "/threads?space_id=s1&project_id=p3&space_manager=1")).json()) as { data: T[] };
    expect(p3.data.map((t) => t.id)).not.toContain("t1");
    const patched = await call("PATCH", "/threads/t2", { group_project_ids: ["p3", "p4", "p5"] });
    expect(((await patched.json()) as T).group_project_ids).toEqual(["p3", "p4", "p5"]);
    const p5 = (await (await call("GET", "/threads?space_id=s1&project_id=p5&space_manager=1")).json()) as { data: T[] };
    expect(p5.data.map((t) => t.id)).toContain("t2");
    const dissolved = await call("PATCH", "/threads/t2", { group_project_ids: null });
    expect(((await dissolved.json()) as T).group_project_ids).toBeNull();
  });

  it("rejects invalid groups with invalid_group", async () => {
    const { call } = setup();
    for (const ids of [["p1"], ["p1", "p2", "p3", "p4", "p5", "p6"], ["p1", "p1"], ["p1", "missing"], ["p1", "nobot"], ["p1", "other"], ["p1", "arch"], "p1,p2"]) {
      const r = await call("POST", "/threads", { space_id: "s1", group_project_ids: ids });
      expect(r.status).toBe(400);
      expect(((await r.json()) as { error_code: string }).error_code).toBe("invalid_group");
    }
    await call("POST", "/threads", { id: "t9", space_id: "s1", project_id: "p1" });
    const bad = await call("PATCH", "/threads/t9", { group_project_ids: ["p1"] });
    expect(bad.status).toBe(400);
  });

  it("creates owner-controlled groups and enforces the invite, acceptance, decline, removal and leave lifecycle", async () => {
    const { call, storage } = setup();
    storage.sql.exec("UPDATE projects SET visibility='private' WHERE id='p2'");
    const created = await call("POST", "/groups", { space_id: "s1", tenant_id: "tenant-1", host_bot_id: "p1", actor_user_id: "owner-p1" });
    expect(created.status).toBe(201);
    const createdBody = await created.json() as { thread: { id: string; project_id: string; thread_tier: string } };
    expect(createdBody.thread).toMatchObject({ project_id: "p1", thread_tier: "tier_2_task" });
    const groupId = createdBody.thread.id;

    for (const invalidTarget of ["../private", "/etc/passwd", "website\\..\\secret", ".avos/tmp"]) {
      const invalidInvite = await call("POST", `/groups/${groupId}/invites`, {
        actor_user_id: "owner-p1", member_bot_id: "p2", requested_preset: "edit_named_target", requested_target: invalidTarget,
      });
      expect(invalidInvite.status).toBe(400);
    }

    const nonOwnerInvite = await call("POST", `/groups/${groupId}/invites`, {
      actor_user_id: "owner-p2", member_bot_id: "p3", requested_preset: "read_only",
    });
    expect(nonOwnerInvite.status).toBe(403);

    const invited = await call("POST", `/groups/${groupId}/invites`, {
      actor_user_id: "owner-p1", member_bot_id: "p2", requested_preset: "edit_named_target", requested_target: "website/homepage",
    });
    expect(invited.status).toBe(201);
    const inviteBody = await invited.json() as { data: { id: string; status: string; accepted_preset: string | null } };
    expect(inviteBody.data).toMatchObject({ status: "pending", accepted_preset: null });
    const visibleToGuestOwner = await call("GET", "/group-invitations?viewer_id=owner-p2");
    expect(await visibleToGuestOwner.json()).toMatchObject({ count: 1 });

    const wrongOwner = await call("POST", `/group-invitations/${inviteBody.data.id}/accept`, { actor_user_id: "owner-p3" });
    expect(wrongOwner.status).toBe(404);
    const elevated = await call("POST", `/group-invitations/${inviteBody.data.id}/accept`, { actor_user_id: "owner-p2", accepted_preset: "full" });
    expect(elevated.status).toBe(403);
    const accepted = await call("POST", `/group-invitations/${inviteBody.data.id}/accept`, {
      actor_user_id: "owner-p2", accepted_preset: "edit_named_target", accepted_target: "website/homepage",
    });
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toMatchObject({ data: { status: "accepted", accepted_preset: "edit_named_target" } });

    const guestChatList = await call("GET", `/threads?space_id=s1&project_id=p2&viewer_id=owner-p2`);
    const guestThreads = ((await guestChatList.json()) as { data: Array<{ id: string; group_host_bot_id?: string; bot_group_members?: Array<{ bot_id: string; status: string }>; viewer_group_bot_ids?: string[]; viewer_group_access_presets?: Record<string, string | null> }> }).data;
    expect(guestThreads.map((thread) => thread.id)).toContain(groupId);
    expect(guestThreads.find((thread) => thread.id === groupId)).toMatchObject({
      group_host_bot_id: "p1",
      bot_group_members: [{ bot_id: "p1", status: "accepted" }, { bot_id: "p2", status: "accepted" }],
      viewer_group_bot_ids: ["p2"],
      viewer_group_access_presets: { p2: "edit_named_target" },
    });
    const canonicalGuestChats = await call("GET", `/threads?space_id=s1&project_id=p2&viewer_id=owner-p2&bot_chat=true`);
    expect(((await canonicalGuestChats.json()) as { data: Array<{ id: string }> }).data.map((thread) => thread.id)).toContain(groupId);
    const guestThread = await call("GET", `/threads/${groupId}?viewer_id=owner-p2`);
    expect(guestThread.status).toBe(200);
    expect(await guestThread.json()).toMatchObject({
      group_host_bot_id: "p1",
      bot_group_members: [{ bot_id: "p1", role: "host", status: "accepted" }, { bot_id: "p2", role: "guest", status: "accepted" }],
      viewer_group_bot_ids: ["p2"],
      viewer_group_access_presets: { p2: "edit_named_target" },
    });
    const hostThread = await call("GET", `/threads/${groupId}?viewer_id=owner-p1`);
    expect(await hostThread.json()).toMatchObject({ viewer_group_access_presets: { p1: null } });
    const canonicalGuestThread = await call("GET", `/threads/${groupId}?viewer_id=owner-p2&bot_chat=true&bot_id=p2`);
    expect(canonicalGuestThread.status).toBe(200);
    expect(await canonicalGuestThread.json()).toMatchObject({ group_host_bot_id: "p1", viewer_group_bot_ids: ["p2"] });
    expect((await call("GET", `/threads/${groupId}?viewer_id=owner-p3&bot_chat=true&bot_id=p3`)).status).toBe(404);
    expect((await call("GET", `/threads/${groupId}?viewer_id=owner-p2&bot_chat=true&bot_id=p3`)).status).toBe(404);
    expect((await call("GET", `/threads/${groupId}?viewer_id=owner-p3`)).status).toBe(404);
    const unrelatedChatList = await call("GET", `/threads?space_id=s1&project_id=p3&viewer_id=owner-p3`);
    expect(((await unrelatedChatList.json()) as { data: Array<{ id: string }> }).data.map((thread) => thread.id)).not.toContain(groupId);
    const unrelatedCanonicalChats = await call("GET", `/threads?space_id=s1&project_id=p3&viewer_id=owner-p3&bot_chat=true`);
    expect(((await unrelatedCanonicalChats.json()) as { data: Array<{ id: string }> }).data.map((thread) => thread.id)).not.toContain(groupId);

    const duplicate = await call("POST", `/groups/${groupId}/invites`, {
      actor_user_id: "owner-p1", member_bot_id: "p2", requested_preset: "read_only",
    });
    expect(duplicate.status).toBe(409);
    const removed = await call("DELETE", `/groups/${groupId}/members/p2`, { actor_user_id: "owner-p1" });
    expect(await removed.json()).toMatchObject({ data: { status: "removed", removed_at: expect.any(String) } });
    expect((await call("GET", `/threads/${groupId}?viewer_id=owner-p2&bot_chat=true&bot_id=p2`)).status).toBe(404);

    const declinedInvite = await call("POST", `/groups/${groupId}/invites`, {
      actor_user_id: "owner-p1", member_bot_id: "p3", requested_preset: "shared_files",
    });
    const declinedBody = await declinedInvite.json() as { data: { id: string } };
    const declined = await call("POST", `/group-invitations/${declinedBody.data.id}/decline`, { actor_user_id: "owner-p3" });
    expect(await declined.json()).toMatchObject({ data: { status: "declined", declined_at: expect.any(String) } });

    const reInvited = await call("POST", `/groups/${groupId}/invites`, {
      actor_user_id: "owner-p1", member_bot_id: "p2", requested_preset: "shared_files",
    });
    const reInviteBody = await reInvited.json() as { data: { id: string } };
    const reAccepted = await call("POST", `/group-invitations/${reInviteBody.data.id}/accept`, { actor_user_id: "owner-p2" });
    expect(reAccepted.status).toBe(200);
    const left = await call("POST", `/groups/${groupId}/leave`, { actor_user_id: "owner-p2", member_bot_id: "p2" });
    expect(await left.json()).toMatchObject({ data: { status: "left", removed_at: expect.any(String) } });
    const rows = (await (await call("GET", `/groups/${groupId}/members?viewer_id=owner-p1`)).json()) as { data: Array<{ status: string }> };
    expect(rows.data.map((row) => row.status).sort()).toEqual(["accepted", "declined", "left", "removed"]);
  });

  it("lets a guest owner accept a narrower preset than the host requested", async () => {
    const { call } = setup();
    const cases = [
      { accepted_preset: "read_only" },
      { accepted_preset: "shared_files" },
      { accepted_preset: "edit_named_target", accepted_target: "website/homepage" },
    ];
    for (const accepted of cases) {
      const created = await call("POST", "/groups", {
        space_id: "s1", tenant_id: "tenant-1", host_bot_id: "p1", actor_user_id: "owner-p1",
      });
      const groupId = ((await created.json()) as { thread: { id: string } }).thread.id;
      const invited = await call("POST", `/groups/${groupId}/invites`, {
        actor_user_id: "owner-p1", member_bot_id: "p2", requested_preset: "full",
      });
      const inviteId = ((await invited.json()) as { data: { id: string } }).data.id;
      const response = await call("POST", `/group-invitations/${inviteId}/accept`, {
        actor_user_id: "owner-p2", ...accepted,
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ data: { status: "accepted", accepted_preset: accepted.accepted_preset } });
    }
  });

  it("limits canonical bot chat detail to its current owner and owner-private chats", async () => {
    const { call, storage } = setup();
    storage.sql.exec(`INSERT INTO threads(id,space_id,project_id,title,status,thread_kind,thread_tier,system_internal,created_by,created_at,updated_at)
      VALUES('private-p1','s1','p1','Owner chat','active','primary','tier_4_scratchpad',0,'owner-p1','2026-12-03','2026-12-03')`);
    storage.sql.exec(`INSERT INTO threads(id,space_id,project_id,title,status,thread_kind,thread_tier,system_internal,created_by,created_at,updated_at)
      VALUES('private-old-owner','s1','p1','Former owner chat','active','primary','tier_4_scratchpad',0,'former-owner','2026-12-03','2026-12-03')`);
    storage.sql.exec("INSERT INTO space_members(space_id,user_id,role) VALUES('s1','former-owner','member')");

    const own = await call("GET", "/threads/private-p1?viewer_id=owner-p1&bot_chat=true&bot_id=p1");
    expect(own.status).toBe(200);
    expect(await own.json()).toMatchObject({ id: "private-p1", project_id: "p1" });
    for (const url of [
      "/threads/private-p1?viewer_id=owner-p2&bot_chat=true&bot_id=p1",
      "/threads/private-p1?viewer_id=owner-p1&bot_chat=true&bot_id=p2",
      "/threads/private-old-owner?viewer_id=former-owner&bot_chat=true&bot_id=p1",
    ]) expect((await call("GET", url)).status).toBe(404);
    expect((await call("GET", "/threads/private-p1?viewer_id=owner-p1&bot_chat=true&bot_id=p1&include_system=true")).status).toBe(200);
  });

  it("requires an existing host spend cap for opt-in group pool and exposes the setting only to current guest authority", async () => {
    const { call, storage } = setup();
    const invalidFlag = await call("POST", "/groups", {
      space_id: "s1", tenant_id: "tenant-1", host_bot_id: "p1", actor_user_id: "owner-p1", group_pool_enabled: "yes",
    });
    expect(invalidFlag.status).toBe(400);

    const denied = await call("POST", "/groups", {
      space_id: "s1", tenant_id: "tenant-1", host_bot_id: "p1", actor_user_id: "owner-p1", group_pool_enabled: true,
    });
    expect(denied.status).toBe(409);
    expect(await denied.json()).toMatchObject({ error_code: "group_pool_requires_host_spend_cap" });

    storage.sql.exec("UPDATE projects SET daily_spend_cap_credits=500 WHERE id='p1'");
    const created = await call("POST", "/groups", {
      space_id: "s1", tenant_id: "tenant-1", host_bot_id: "p1", actor_user_id: "owner-p1", group_pool_enabled: true,
    });
    expect(created.status).toBe(201);
    const createdBody = await created.json() as { group_pool_enabled: boolean; thread: { id: string } };
    expect(createdBody.group_pool_enabled).toBe(true);
    const groupId = createdBody.thread.id;
    const invited = await call("POST", `/groups/${groupId}/invites`, {
      actor_user_id: "owner-p1", member_bot_id: "p2", requested_preset: "read_only",
    });
    const inviteId = ((await invited.json()) as { data: { id: string } }).data.id;
    expect((await call("POST", `/group-invitations/${inviteId}/accept`, { actor_user_id: "owner-p2" })).status).toBe(200);

    const authority = await call("POST", `/groups/${groupId}/guest-authority`, { actor_user_id: "owner-p1", guest_bot_id: "p2" });
    expect(authority.status).toBe(200);
    expect(await authority.json()).toMatchObject({ data: { host_pool_enabled: true } });
    expect((await call("POST", `/groups/${groupId}/guest-authority`, { actor_user_id: "owner-p3", guest_bot_id: "p2" })).status).toBe(404);
  });

  it("returns a current guest run authority only to an accepted group owner and revokes it on membership loss", async () => {
    const { call, storage } = setup();
    await call("PUT", "/projects/p2/guest-model-policy", {
      actor_user_id: "owner-p2", guest_model_id: "openrouter/z-ai/glm-5.3-flash",
      fallback_model_id: "openrouter/openai/gpt-4.1-mini",
    });
    const created = await call("POST", "/groups", { space_id: "s1", tenant_id: "tenant-1", host_bot_id: "p1", actor_user_id: "owner-p1" });
    const groupId = ((await created.json()) as { thread: { id: string } }).thread.id;
    const invited = await call("POST", `/groups/${groupId}/invites`, {
      actor_user_id: "owner-p1", member_bot_id: "p2", requested_preset: "edit_named_target", requested_target: "website/homepage",
    });
    const inviteId = ((await invited.json()) as { data: { id: string } }).data.id;
    await call("POST", `/group-invitations/${inviteId}/accept`, {
      actor_user_id: "owner-p2", accepted_preset: "read_only",
    });

    const resolved = await call("POST", `/groups/${groupId}/guest-authority`, {
      actor_user_id: "owner-p1", guest_bot_id: "p2",
    });
    expect(resolved.status).toBe(200);
    expect(await resolved.json()).toMatchObject({ data: {
      group_thread_id: groupId, host_bot_id: "p1", guest_bot_id: "p2", guest_owner_user_id: "owner-p2",
      guest_agent_id: "bot-p2", requested_preset: "edit_named_target", accepted_preset: "read_only", accepted_target: null,
      requested_target: "website/homepage",
      guest_model_id: "openrouter/z-ai/glm-5.3-flash", fallback_model_id: "openrouter/openai/gpt-4.1-mini",
    } });
    storage.sql.exec("UPDATE bot_group_memberships SET accepted_preset='shared_files' WHERE group_thread_id=? AND member_bot_id='p2'", groupId);
    expect((await call("POST", `/groups/${groupId}/guest-authority`, { actor_user_id: "owner-p1", guest_bot_id: "p2" })).status).toBe(404);
    storage.sql.exec("UPDATE bot_group_memberships SET accepted_preset='read_only' WHERE group_thread_id=? AND member_bot_id='p2'", groupId);
    storage.sql.exec("UPDATE bot_group_memberships SET requested_target='../private' WHERE group_thread_id=? AND member_bot_id='p2'", groupId);
    expect((await call("POST", `/groups/${groupId}/guest-authority`, { actor_user_id: "owner-p1", guest_bot_id: "p2" })).status).toBe(404);
    storage.sql.exec("UPDATE bot_group_memberships SET requested_target='website/homepage' WHERE group_thread_id=? AND member_bot_id='p2'", groupId);
    const publicThread = await call("GET", `/threads/${groupId}?viewer_id=owner-p1`);
    const publicJson = await publicThread.json() as Record<string, unknown>;
    expect(publicJson).not.toHaveProperty("guest_owner_user_id");
    expect(publicJson).not.toHaveProperty("accepted_preset");
    expect((await call("POST", `/groups/${groupId}/guest-authority`, { actor_user_id: "owner-p3", guest_bot_id: "p2" })).status).toBe(404);

    storage.sql.exec("UPDATE projects SET created_by='owner-p3' WHERE id='p2'");
    expect((await call("POST", `/groups/${groupId}/guest-authority`, { actor_user_id: "owner-p1", guest_bot_id: "p2" })).status).toBe(404);
    storage.sql.exec("UPDATE projects SET created_by='owner-p2' WHERE id='p2'");
    storage.sql.exec("DELETE FROM space_members WHERE space_id='s1' AND user_id='owner-p2'");
    expect((await call("POST", `/groups/${groupId}/guest-authority`, { actor_user_id: "owner-p1", guest_bot_id: "p2" })).status).toBe(404);
    expect((await call("GET", `/threads/${groupId}?viewer_id=owner-p2`)).status).toBe(404);
  });

  it("lets only the bot owner configure a guest model and optional fallback", async () => {
    const { call, storage } = setup();
    const path = "/projects/p2/guest-model-policy";
    const saved = await call("PUT", path, {
      actor_user_id: "owner-p2", guest_model_id: "openrouter/z-ai/glm-5.3-flash",
      fallback_model_id: "openrouter/openai/gpt-4.1-mini",
    });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ data: {
      project_id: "p2", guest_model_id: "openrouter/z-ai/glm-5.3-flash",
      fallback_model_id: "openrouter/openai/gpt-4.1-mini",
    } });
    expect(await (await call("GET", `${path}?viewer_id=owner-p2`)).json()).toMatchObject({ data: {
      project_id: "p2", guest_model_id: "openrouter/z-ai/glm-5.3-flash",
      fallback_model_id: "openrouter/openai/gpt-4.1-mini",
    } });
    expect((await call("PUT", path, { actor_user_id: "owner-p1", guest_model_id: "openrouter/z-ai/glm-5.3-flash" })).status).toBe(404);
    expect((await call("GET", `${path}?viewer_id=owner-p1`)).status).toBe(404);
    expect((await call("PUT", path, { actor_user_id: "owner-p2", guest_model_id: "not-a-model" })).status).toBe(400);
    expect((await call("PUT", path, { actor_user_id: "owner-p2", guest_model_id: "openrouter/z-ai/glm-5.3-flash", fallback_model_id: "openrouter/z-ai/glm-5.3-flash" })).status).toBe(400);
    storage.sql.exec("DELETE FROM space_members WHERE space_id='s1' AND user_id='owner-p2'");
    expect((await call("GET", `${path}?viewer_id=owner-p2`)).status).toBe(404);
  });

  it("lets each bot owner control group mentions and resolves eligible targets at dispatch", async () => {
    const { call, storage } = setup();
    const policyPath = "/projects/p2/mention-policy";
    expect(await (await call("GET", `${policyPath}?viewer_id=owner-p2`)).json()).toMatchObject({
      data: { project_id: "p2", policy: "group_members" },
    });
    expect((await call("PUT", policyPath, { actor_user_id: "owner-p1", policy: "nobody" })).status).toBe(404);
    expect((await call("PUT", policyPath, { actor_user_id: "owner-p2", policy: "invalid" })).status).toBe(400);
    expect((await call("PUT", policyPath, { actor_user_id: "owner-p2", policy: "nobody" })).status).toBe(200);
    expect((await call("PUT", "/projects/p1/mention-policy", { actor_user_id: "owner-p1", policy: "anyone" })).status).toBe(200);

    const created = await call("POST", "/groups", { space_id: "s1", tenant_id: "tenant-1", host_bot_id: "p1", actor_user_id: "owner-p1" });
    const groupId = ((await created.json()) as { thread: { id: string } }).thread.id;
    const invited = await call("POST", `/groups/${groupId}/invites`, {
      actor_user_id: "owner-p1", member_bot_id: "p2", requested_preset: "read_only",
    });
    const inviteId = ((await invited.json()) as { data: { id: string } }).data.id;
    await call("POST", `/group-invitations/${inviteId}/accept`, { actor_user_id: "owner-p2" });

    const fromHost = await call("POST", `/groups/${groupId}/mention-targets`, { actor_user_id: "owner-p1" });
    expect(await fromHost.json()).toEqual({ allowed_bot_ids: ["p1"] });
    const fromGuestOwner = await call("POST", `/groups/${groupId}/mention-targets`, { actor_user_id: "owner-p2" });
    expect(((await fromGuestOwner.json()) as { allowed_bot_ids: string[] }).allowed_bot_ids.sort()).toEqual(["p1", "p2"]);
    const fromHostBot = await call("POST", `/groups/${groupId}/mention-targets`, { source_bot_id: "p1" });
    expect(await fromHostBot.json()).toEqual({ allowed_bot_ids: ["p1"] });
    const fromGuestBot = await call("POST", `/groups/${groupId}/mention-targets`, { source_bot_id: "p2" });
    expect(((await fromGuestBot.json()) as { allowed_bot_ids: string[] }).allowed_bot_ids.sort()).toEqual(["p1", "p2"]);
    expect((await call("POST", `/groups/${groupId}/mention-targets`, { actor_user_id: "owner-p2", source_bot_id: "p2" })).status).toBe(400);
    expect((await call("POST", `/groups/${groupId}/mention-targets`, { source_bot_id: "outsider-bot" })).status).toBe(404);
    expect((await call("POST", `/groups/${groupId}/mention-targets`, { actor_user_id: "outsider" })).status).toBe(404);
    storage.sql.exec("DELETE FROM space_members WHERE space_id='s1' AND user_id='owner-p2'");
    expect(await (await call("POST", `/groups/${groupId}/mention-targets`, { actor_user_id: "owner-p1" })).json())
      .toEqual({ allowed_bot_ids: ["p1"] });
    expect((await call("POST", `/groups/${groupId}/mention-targets`, { source_bot_id: "p2" })).status).toBe(404);
  });

  it("binds host and accepted guest owners to the group workspace and fails closed after removal", async () => {
    const { call, storage } = setup();
    const created = await call("POST", "/groups", { space_id: "s1", tenant_id: "tenant-1", host_bot_id: "p1", actor_user_id: "owner-p1" });
    const groupId = ((await created.json()) as { thread: { id: string } }).thread.id;
    const session = await call("POST", "/sessions", { space_id: "s1", tenant_id: "tenant-1", thread_id: groupId });
    const sessionId = ((await session.json()) as { id: string }).id;
    const invite = await call("POST", `/groups/${groupId}/invites`, { actor_user_id: "owner-p1", member_bot_id: "p2", requested_preset: "read_only" });
    const inviteId = ((await invite.json()) as { data: { id: string } }).data.id;
    await call("POST", `/group-invitations/${inviteId}/accept`, { actor_user_id: "owner-p2", accepted_preset: "read_only" });

    const host = await call("POST", `/sessions/${sessionId}/group-workspace-authority`, { actor_user_id: "owner-p1", bot_id: "p1" });
    expect(host.headers.get("x-naelao-authority-do-route")).toBe("matched");
    expect(await host.json()).toEqual({ data: { is_group: true, authorized: true, group_thread_id: groupId, bot_id: "p1", bot_owner_user_id: "owner-p1", agent_id: "bot-p1", role: "host" } });
    const guest = await call("POST", `/sessions/${sessionId}/group-workspace-authority`, { actor_user_id: "owner-p2", bot_id: "p2" });
    expect(await guest.json()).toEqual({ data: { is_group: true, authorized: true, group_thread_id: groupId, bot_id: "p2", bot_owner_user_id: "owner-p2", agent_id: "bot-p2", role: "guest" } });
    const hostInvokedByGuestOwner = await call("POST", `/sessions/${sessionId}/group-workspace-authority`, { actor_user_id: "owner-p2", bot_id: "p1" });
    expect(await hostInvokedByGuestOwner.json()).toEqual({ data: {
      is_group: true, authorized: true, group_thread_id: groupId, bot_id: "p1", bot_owner_user_id: "owner-p1", agent_id: "bot-p1",
      role: "host", actor_is_bot_owner: false,
    } });
    const guestInvokedByHostOwner = await call("POST", `/sessions/${sessionId}/group-workspace-authority`, { actor_user_id: "owner-p1", bot_id: "p2" });
    expect(await guestInvokedByHostOwner.json()).toMatchObject({ data: { is_group: true, authorized: true, bot_id: "p2", actor_is_bot_owner: false } });
    const thirdInvite = await call("POST", `/groups/${groupId}/invites`, { actor_user_id: "owner-p1", member_bot_id: "p3", requested_preset: "read_only" });
    const thirdInviteId = ((await thirdInvite.json()) as { data: { id: string } }).data.id;
    await call("POST", `/group-invitations/${thirdInviteId}/accept`, { actor_user_id: "owner-p3", accepted_preset: "read_only" });
    storage.sql.exec("DELETE FROM space_members WHERE space_id='s1' AND user_id='owner-p3'");
    const guestOwnerMembershipLost = await call("POST", `/sessions/${sessionId}/group-workspace-authority`, { actor_user_id: "owner-p1", bot_id: "p3" });
    expect(await guestOwnerMembershipLost.json()).toEqual({ data: { is_group: true, authorized: false } });
    const wrongOwner = await call("POST", `/sessions/${sessionId}/group-workspace-authority`, { actor_user_id: "owner-p3", bot_id: "p2" });
    expect(await wrongOwner.json()).toEqual({ data: { is_group: true, authorized: false } });
    const noActor = await call("POST", `/sessions/${sessionId}/group-workspace-authority`, { bot_id: "p1" });
    expect(await noActor.json()).toEqual({ data: { is_group: true, authorized: false } });

    await call("DELETE", `/groups/${groupId}/members/p2`, { actor_user_id: "owner-p1" });
    const removed = await call("POST", `/sessions/${sessionId}/group-workspace-authority`, { actor_user_id: "owner-p2", bot_id: "p2" });
    expect(await removed.json()).toEqual({ data: { is_group: true, authorized: false } });
    const removedOwnerCannotInvokeHost = await call("POST", `/sessions/${sessionId}/group-workspace-authority`, { actor_user_id: "owner-p2", bot_id: "p1" });
    expect(await removedOwnerCannotInvokeHost.json()).toEqual({ data: { is_group: true, authorized: false } });
    // The group's host owner losing Space membership revokes the shared namespace for everyone.
    storage.sql.exec("DELETE FROM space_members WHERE space_id='s1' AND user_id='owner-p1'");
    const hostMembershipLost = await call("POST", `/sessions/${sessionId}/group-workspace-authority`, { actor_user_id: "owner-p1", bot_id: "p1" });
    expect(await hostMembershipLost.json()).toEqual({ data: { is_group: true, authorized: false } });
    const privateChat = await call("POST", "/sessions/private-session/group-workspace-authority", { actor_user_id: "owner-p1", bot_id: "p1" });
    expect(privateChat.headers.get("x-naelao-authority-do-route")).toBe("matched");
    expect(await privateChat.json()).toEqual({ data: { is_group: false } });
    const ownerGuard = await call("POST", `/sessions/${sessionId}/group-workspace-authority?end_user_id=qa-wrong-owner`, { actor_user_id: "owner-p1", bot_id: "p1" });
    expect(ownerGuard.status).toBe(404);
    expect(ownerGuard.headers.get("x-naelao-authority-do-route")).toBe("session_owner_guard");
    const unmatchedMethod = await call("GET", `/sessions/${sessionId}/group-workspace-authority`);
    expect(unmatchedMethod.status).toBe(404);
    expect(unmatchedMethod.headers.get("x-naelao-authority-do-route")).toBe("unmatched");
    const malformedAuthorityPath = await call("POST", `/unexpected/sessions/${sessionId}/group-workspace-authority`, { actor_user_id: "owner-p1", bot_id: "p1" });
    expect(malformedAuthorityPath.status).toBe(404);
    expect(malformedAuthorityPath.headers.get("x-naelao-authority-do-route")).toBe("path_shape_mismatch");
  });

  it("limits private-file publication authority to the current group host owner", async () => {
    const { call } = setup();
    const created = await call("POST", "/groups", { space_id: "s1", tenant_id: "tenant-1", host_bot_id: "p1", actor_user_id: "owner-p1" });
    const groupId = ((await created.json()) as { thread: { id: string } }).thread.id;
    const invite = await call("POST", `/groups/${groupId}/invites`, { actor_user_id: "owner-p1", member_bot_id: "p2", requested_preset: "read_only" });
    const inviteId = ((await invite.json()) as { data: { id: string } }).data.id;
    await call("POST", `/group-invitations/${inviteId}/accept`, { actor_user_id: "owner-p2", accepted_preset: "read_only" });
    const host = await call("POST", `/groups/${groupId}/publish-authority`, { actor_user_id: "owner-p1" });
    expect(await host.json()).toEqual({ data: { group_thread_id: groupId, host_bot_id: "p1", owner_user_id: "owner-p1" } });
    expect((await call("POST", `/groups/${groupId}/publish-authority`, { actor_user_id: "owner-p2" })).status).toBe(403);
    expect((await call("POST", `/groups/${groupId}/publish-authority`, { actor_user_id: "owner-p3" })).status).toBe(403);
  });

  it("counts pending invitations toward the five-bot group limit", async () => {
    const { call } = setup();
    const created = await call("POST", "/groups", { space_id: "s1", host_bot_id: "p4", actor_user_id: "owner-p4" });
    const groupId = ((await created.json()) as { thread: { id: string } }).thread.id;
    for (const botId of ["p1", "p2", "p3", "p5"]) {
      const invite = await call("POST", `/groups/${groupId}/invites`, {
        actor_user_id: "owner-p4", member_bot_id: botId, requested_preset: "read_only",
      });
      expect(invite.status).toBe(201);
    }
    const fifthGuest = await call("POST", `/groups/${groupId}/invites`, {
      actor_user_id: "owner-p4", member_bot_id: "p6", requested_preset: "read_only",
    });
    expect(fifthGuest.status).toBe(409);
    expect(await fifthGuest.json()).toMatchObject({ error_code: "group_capacity_reached" });
  });

  it("lets a Space admin remove a guest through membership metadata without reading the group chat", async () => {
    const { call, storage } = setup();
    storage.sql.exec("INSERT INTO space_members(space_id,user_id,role) VALUES('s1','space-admin','admin')");
    const created = await call("POST", "/groups", { space_id: "s1", host_bot_id: "p1", actor_user_id: "owner-p1" });
    const groupId = ((await created.json()) as { thread: { id: string } }).thread.id;
    const invite = await call("POST", `/groups/${groupId}/invites`, { actor_user_id: "owner-p1", member_bot_id: "p2", requested_preset: "read_only" });
    const inviteId = ((await invite.json()) as { data: { id: string } }).data.id;
    await call("POST", `/group-invitations/${inviteId}/accept`, { actor_user_id: "owner-p2", accepted_preset: "read_only" });

    const adminList = await call("GET", "/groups/admin-memberships?space_id=s1&viewer_id=space-admin");
    expect(adminList.status).toBe(200);
    expect(await adminList.json()).toMatchObject({
      metadata_only: true,
      count: 1,
      data: [{ thread_id: groupId, host_bot_id: "p1", bot_id: "p2", status: "accepted", accepted_preset: "read_only" }],
    });
    expect((await call("GET", "/groups/admin-memberships?space_id=s1&viewer_id=owner-p3")).status).toBe(403);
    expect((await call("DELETE", `/groups/${groupId}/members/p2`, { actor_user_id: "owner-p3" })).status).toBe(403);
    expect((await call("DELETE", `/groups/${groupId}/members/p1`, { actor_user_id: "space-admin" })).status).toBe(400);

    const removed = await call("DELETE", `/groups/${groupId}/members/p2`, { actor_user_id: "space-admin" });
    expect(await removed.json()).toMatchObject({ data: { status: "removed", removed_at: expect.any(String) } });
    expect((await call("GET", `/threads/${groupId}?viewer_id=space-admin`)).status).toBe(404);
    expect((await call("GET", `/threads/${groupId}?viewer_id=owner-p2`)).status).toBe(404);
    expect(await (await call("GET", "/groups/admin-memberships?space_id=s1&viewer_id=space-admin")).json()).toMatchObject({ count: 0, data: [] });
  });

  it("provides a read-only, metadata-only legacy-sharing preview to Space admins", async () => {
    const { call, storage } = setup();
    storage.sql.exec("INSERT INTO space_members(space_id,user_id,role) VALUES('s1','space-admin','admin')");
    const denied = await call("GET", "/bot-sharing-migration/preview?space_id=s1&viewer_id=owner-p1");
    expect(denied.status).toBe(403);
    const response = await call("GET", "/bot-sharing-migration/preview?space_id=s1&viewer_id=space-admin");
    expect(response.status).toBe(200);
    const preview = await response.json() as Record<string, unknown>;
    expect(preview).toMatchObject({ read_only: true, metadata_only: true, conversion_records: 0, open_quarantine_records: 0 });
    expect(preview).not.toHaveProperty("user_ids");
    expect(preview).not.toHaveProperty("messages");
    expect(preview).not.toHaveProperty("files");
    expect(preview).not.toHaveProperty("owner_ids");
    expect((preview.issue_counts as Record<string, number>).group_capacity_exceeded).toBeGreaterThan(0);
  });

  it("retires legacy sharing per Space only after candidates are gone and blocks new legacy grants", async () => {
    const { call, storage } = setup();
    storage.sql.exec("INSERT INTO space_members(space_id,user_id,role) VALUES('s1','space-admin','admin')");
    const path = "/bot-sharing-migration/retire?space_id=s1&viewer_id=space-admin";
    expect((await call("POST", path, {})).status).toBe(400);
    expect(await (await call("POST", path, { confirmation: "retire_legacy_sharing" })).json())
      .toMatchObject({ error_code: "legacy_sharing_candidates_remain", candidate_projects: 7 });

    storage.sql.exec("UPDATE projects SET visibility='private' WHERE space_id='s1'");
    const retired = await call("POST", path, { confirmation: "retire_legacy_sharing" });
    expect(retired.status).toBe(200);
    expect(await retired.json()).toMatchObject({ space_id: "s1", retired: true, retired_by: "space-admin", idempotent: false });
    expect(await (await call("GET", "/bot-sharing-migration/preview?space_id=s1&viewer_id=space-admin")).json())
      .toMatchObject({ candidate_projects: 0, candidate_legacy_group_chats: 0, legacy_sharing_retired: true });
    expect(await (await call("POST", path, { confirmation: "retire_legacy_sharing" })).json())
      .toMatchObject({ retired: true, idempotent: true });
    expect((await call("GET", "/projects/p1/members")).status).toBe(410);

    const explicitPublic = await call("POST", "/projects", { space_id: "s1", name: "Legacy public", visibility: "public" });
    expect(explicitPublic.status).toBe(409);
    const privateBot = await call("POST", "/projects", { space_id: "s1", name: "Private after retirement", created_by: "owner-p1" });
    expect(await privateBot.json()).toMatchObject({ visibility: "private" });
    expect((await call("PATCH", "/projects/p1", { visibility: "public" })).status).toBe(409);
    expect((await call("POST", "/projects/p1/members", { user_id: "owner-p2", role: "viewer" })).status).toBe(410);
    await call("POST", "/threads", { id: "owner-private-chat", space_id: "s1", project_id: "p1", created_by: "owner-p1" });
    expect((await call("GET", "/threads/owner-private-chat?viewer_id=space-admin&space_manager=1")).status).toBe(404);
    expect((await call("GET", "/threads/owner-private-chat?viewer_id=owner-p1")).status).toBe(200);
    expect((await call("POST", "/threads", { space_id: "s1", group_project_ids: ["p1", "p2"] })).status).toBe(409);
    await call("POST", "/threads", { id: "plain-after-retirement", space_id: "s1", project_id: "p1" });
    expect((await call("PATCH", "/threads/plain-after-retirement", { group_project_ids: ["p1", "p2"] })).status).toBe(409);
  });

  it("converts eligible shared projects atomically, creates pending read-only invitations, and is idempotent", async () => {
    const { call, storage } = setup();
    storage.sql.exec("DELETE FROM space_members WHERE space_id='s1' AND user_id NOT IN ('owner-p1','owner-p2')");
    storage.sql.exec("UPDATE projects SET visibility='private' WHERE id!='p1'");
    storage.sql.exec("INSERT INTO project_members(project_id,user_id,role) VALUES('p1','owner-p2','editor')");
    storage.sql.exec("INSERT INTO space_members(space_id,user_id,role) VALUES('s1','space-admin','admin')");
    storage.sql.exec("INSERT INTO projects(id,space_id,name,visibility,status,default_agent_id,created_by) VALUES('admin-bot','s1','Admin bot','private','active','agent-admin','space-admin')");
    const path = "/bot-sharing-migration/convert?space_id=s1&viewer_id=space-admin";
    const converted = await call("POST", path, { confirmation: "convert_legacy_sharing", limit: 2 });
    expect(converted.status).toBe(200);
    expect(await converted.json()).toMatchObject({ processed: 1, converted: 1, projects_converted: 1, quarantined: 0 });
    expect(storage.sql.exec<{ visibility: string }>("SELECT visibility FROM projects WHERE id='p1'").toArray()[0]?.visibility).toBe("private");
    expect(storage.sql.exec<{ count: number }>("SELECT COUNT(*) AS count FROM project_members WHERE project_id='p1' AND user_id='owner-p2'").toArray()[0]?.count).toBe(0);
    const conversion = storage.sql.exec<{ group_thread_id: string; status: string }>(
      "SELECT group_thread_id,status FROM bot_legacy_share_conversions WHERE space_id='s1' AND source_type='project' AND source_id='p1'").toArray()[0];
    expect(conversion?.status).toBe("converted");
    expect(storage.sql.exec<{ role: string; status: string; requested_preset: string | null }>(
      "SELECT role,status,requested_preset FROM bot_group_memberships WHERE group_thread_id=? ORDER BY role DESC", conversion?.group_thread_id).toArray())
      .toEqual([{ role: "host", status: "accepted", requested_preset: null },
        { role: "guest", status: "pending", requested_preset: "read_only" },
        { role: "guest", status: "pending", requested_preset: "read_only" }]);
    const repeat = await call("POST", path, { confirmation: "convert_legacy_sharing", limit: 2 });
    expect(await repeat.json()).toMatchObject({ processed: 0, converted: 0, quarantined: 0 });
    expect(storage.sql.exec<{ count: number }>("SELECT COUNT(*) AS count FROM bot_group_memberships WHERE group_thread_id=?", conversion?.group_thread_id).toArray()[0]?.count).toBe(3);
  });

  it("re-quarantines a converted project if legacy public access is reintroduced", async () => {
    const { call, storage } = setup();
    storage.sql.exec("DELETE FROM space_members WHERE space_id='s1' AND user_id NOT IN ('owner-p1','owner-p2')");
    storage.sql.exec("UPDATE projects SET visibility='private' WHERE id!='p1'");
    storage.sql.exec("INSERT INTO project_members(project_id,user_id,role) VALUES('p1','owner-p2','editor')");
    storage.sql.exec("INSERT INTO space_members(space_id,user_id,role) VALUES('s1','space-admin','admin')");
    storage.sql.exec("INSERT INTO projects(id,space_id,name,visibility,status,default_agent_id,created_by) VALUES('admin-bot','s1','Admin bot','private','active','agent-admin','space-admin')");
    const path = "/bot-sharing-migration/convert?space_id=s1&viewer_id=space-admin";
    expect(await (await call("POST", path, { confirmation: "convert_legacy_sharing", limit: 1 })).json())
      .toMatchObject({ processed: 1, converted: 1, projects_converted: 1 });

    storage.sql.exec("UPDATE projects SET visibility='public' WHERE id='p1'");
    const preview = await call("GET", "/bot-sharing-migration/preview?space_id=s1&viewer_id=space-admin");
    expect(await preview.json()).toMatchObject({ candidate_projects: 1, ready_projects: 1 });

    expect(await (await call("POST", path, { confirmation: "convert_legacy_sharing", limit: 1 })).json())
      .toMatchObject({ processed: 1, quarantined: 1, converted: 0, projects_converted: 0 });
    expect(storage.sql.exec<{ visibility: string }>("SELECT visibility FROM projects WHERE id='p1'").toArray()[0]?.visibility).toBe("private");
    expect(storage.sql.exec<{ status: string }>("SELECT status FROM bot_legacy_share_conversions WHERE source_type='project' AND source_id='p1'").toArray()[0]?.status).toBe("quarantined");
    expect(storage.sql.exec<{ count: number }>("SELECT COUNT(*) AS count FROM project_members WHERE project_id='p1' AND user_id!='owner-p1'").toArray()[0]?.count).toBe(0);
    expect(await (await call("GET", "/bot-sharing-migration/preview?space_id=s1&viewer_id=space-admin")).json())
      .toMatchObject({ candidate_projects: 0, candidate_legacy_group_chats: 0, open_quarantine_records: 1 });
  });

  it("quarantines ambiguous legacy project owners and revokes legacy ACL visibility", async () => {
    const { call, storage } = setup();
    storage.sql.exec("DELETE FROM space_members WHERE space_id='s1' AND user_id NOT IN ('owner-p1','owner-p2')");
    storage.sql.exec("UPDATE projects SET visibility='private' WHERE id!='p1'");
    storage.sql.exec("INSERT INTO projects(id,space_id,name,visibility,status,default_agent_id,created_by) VALUES('p2-extra','s1','Extra','private','active','agent-extra','owner-p2')");
    storage.sql.exec("INSERT INTO project_members(project_id,user_id,role) VALUES('p1','owner-p2','editor')");
    storage.sql.exec("INSERT INTO space_members(space_id,user_id,role) VALUES('s1','space-admin','admin')");
    storage.sql.exec("INSERT INTO projects(id,space_id,name,visibility,status,default_agent_id,created_by) VALUES('admin-bot','s1','Admin bot','private','active','agent-admin','space-admin')");
    const response = await call("POST", "/bot-sharing-migration/convert?space_id=s1&viewer_id=space-admin", {
      confirmation: "convert_legacy_sharing", limit: 1,
    });
    expect(await response.json()).toMatchObject({ processed: 1, quarantined: 1, converted: 0 });
    expect(storage.sql.exec<{ status: string }>("SELECT status FROM bot_legacy_share_conversions WHERE source_type='project' AND source_id='p1'").toArray()[0]?.status).toBe("quarantined");
    expect(storage.sql.exec<{ issue_code: string }>("SELECT issue_code FROM bot_legacy_share_issues WHERE source_type='project' AND source_id='p1'").toArray().map((row) => row.issue_code)).toContain("member_ambiguous_bot");
    expect(storage.sql.exec<{ member_user_id: string; candidate_bot_ids_json: string }>(
      "SELECT member_user_id,candidate_bot_ids_json FROM bot_legacy_share_quarantine_members WHERE source_type='project' AND source_id='p1'").toArray())
      .toContainEqual({ member_user_id: "owner-p2", candidate_bot_ids_json: '["p2","p2-extra"]' });
    expect(storage.sql.exec<{ visibility: string }>("SELECT visibility FROM projects WHERE id='p1'").toArray()[0]?.visibility).toBe("private");
    expect(storage.sql.exec<{ count: number }>("SELECT COUNT(*) AS count FROM project_members WHERE project_id='p1' AND user_id='owner-p2'").toArray()[0]?.count).toBe(0);
    expect(storage.sql.exec<{ count: number }>("SELECT COUNT(*) AS count FROM bot_group_memberships WHERE group_thread_id IN (SELECT group_thread_id FROM bot_legacy_share_conversions WHERE source_id='p1')").toArray()[0]?.count).toBe(0);
    const preview = await call("GET", "/bot-sharing-migration/preview?space_id=s1&viewer_id=space-admin");
    expect(await preview.json()).toMatchObject({ open_quarantine_records: 1, issue_counts: { member_ambiguous_bot: 1 } });
  });

  it("converts legacy group chats in place before project ACL batches", async () => {
    const { call, storage } = setup();
    storage.sql.exec("UPDATE projects SET visibility='private' WHERE id IN ('p1','p2')");
    const legacy = await call("POST", "/threads", { id: "legacy-group", space_id: "s1", group_project_ids: ["p1", "p2"] });
    expect(legacy.status).toBe(201);
    storage.sql.exec("INSERT INTO space_members(space_id,user_id,role) VALUES('s1','space-admin','admin')");
    const response = await call("POST", "/bot-sharing-migration/convert?space_id=s1&viewer_id=space-admin", {
      confirmation: "convert_legacy_sharing", limit: 1,
    });
    expect(await response.json()).toMatchObject({ processed: 1, converted: 1, groups_converted: 1, projects_converted: 0 });
    expect(storage.sql.exec<{ group_project_ids: string | null }>("SELECT group_project_ids FROM threads WHERE id='legacy-group'").toArray()[0]?.group_project_ids).toBeNull();
    expect(storage.sql.exec<{ role: string; status: string; requested_preset: string | null }>(
      "SELECT role,status,requested_preset FROM bot_group_memberships WHERE group_thread_id='legacy-group' ORDER BY role DESC").toArray())
      .toEqual([{ role: "host", status: "accepted", requested_preset: null }, { role: "guest", status: "pending", requested_preset: "read_only" }]);
    expect((await call("GET", "/threads/legacy-group?viewer_id=owner-p2")).status).toBe(404);
    expect(storage.sql.exec<{ status: string }>("SELECT status FROM bot_legacy_share_conversions WHERE source_type='group_thread' AND source_id='legacy-group'").toArray()[0]?.status).toBe("converted");
  });

  it("converts a legacy group with an existing accepted host membership without duplicating it", async () => {
    const { call, storage } = setup();
    storage.sql.exec("UPDATE projects SET visibility='private' WHERE id IN ('p1','p2')");
    await call("POST", "/threads", { id: "legacy-host-existing", space_id: "s1", group_project_ids: ["p1", "p2"] });
    storage.sql.exec(`INSERT INTO bot_group_memberships
      (id,group_thread_id,space_id,member_bot_id,bot_owner_user_id,role,status,accepted_at,created_at,updated_at)
      VALUES('existing-host','legacy-host-existing','s1','p1','owner-p1','host','accepted',datetime('now'),datetime('now'),datetime('now'))`);
    storage.sql.exec("INSERT INTO space_members(space_id,user_id,role) VALUES('s1','space-admin','admin')");

    expect(await (await call("GET", "/bot-sharing-migration/preview?space_id=s1&viewer_id=space-admin")).json())
      .toMatchObject({ candidate_legacy_group_chats: 1, ready_legacy_group_chats: 1 });
    expect(await (await call("POST", "/bot-sharing-migration/convert?space_id=s1&viewer_id=space-admin", {
      confirmation: "convert_legacy_sharing", limit: 1,
    })).json()).toMatchObject({ processed: 1, converted: 1, groups_converted: 1 });
    expect(storage.sql.exec<{ id: string; role: string; status: string }>(
      "SELECT id,role,status FROM bot_group_memberships WHERE group_thread_id='legacy-host-existing' ORDER BY role DESC").toArray())
      .toEqual([{ id: "existing-host", role: "host", status: "accepted" }, { id: expect.any(String), role: "guest", status: "pending" }]);
    expect(storage.sql.exec<{ group_project_ids: string | null }>("SELECT group_project_ids FROM threads WHERE id='legacy-host-existing'").toArray()[0]?.group_project_ids).toBeNull();
  });

  it("quarantines an over-cap legacy group, preserves its bot roster metadata, and clears the legacy access list", async () => {
    const { call, storage } = setup();
    storage.sql.exec("INSERT INTO threads(id,space_id,project_id,title,status,group_project_ids,created_by) VALUES(?,?,?,?,?,?,?)",
      "legacy-over-cap", "s1", "p1", "Old group", "active", JSON.stringify(["p1", "p2", "p3", "p4", "p5", "p6"]), "owner-p1");
    storage.sql.exec("INSERT INTO space_members(space_id,user_id,role) VALUES('s1','space-admin','admin')");
    const result = await call("POST", "/bot-sharing-migration/convert?space_id=s1&viewer_id=space-admin", {
      confirmation: "convert_legacy_sharing", limit: 1,
    });
    expect(await result.json()).toMatchObject({ processed: 1, quarantined: 1, converted: 0 });
    expect(storage.sql.exec<{ group_project_ids: string | null }>("SELECT group_project_ids FROM threads WHERE id='legacy-over-cap'").toArray()[0]?.group_project_ids).toBeNull();
    expect(storage.sql.exec<{ status: string }>("SELECT status FROM bot_legacy_share_conversions WHERE source_type='group_thread' AND source_id='legacy-over-cap'").toArray()[0]?.status).toBe("quarantined");
    expect(storage.sql.exec<{ member_bot_id: string }>("SELECT member_bot_id FROM bot_legacy_share_quarantine_members WHERE source_type='group_thread' AND source_id='legacy-over-cap'").toArray().map((row) => row.member_bot_id).sort())
      .toEqual(["p1", "p2", "p3", "p4", "p5", "p6"]);
    expect(storage.sql.exec<{ issue_code: string }>("SELECT issue_code FROM bot_legacy_share_issues WHERE source_type='group_thread' AND source_id='legacy-over-cap'").toArray().map((row) => row.issue_code)).toContain("group_capacity_exceeded");
  });

  it("preserves malformed legacy membership payloads in private quarantine metadata before clearing access", async () => {
    const { call, storage } = setup();
    storage.sql.exec("INSERT INTO threads(id,space_id,project_id,title,status,group_project_ids,created_by) VALUES(?,?,?,?,?,?,?)",
      "legacy-malformed", "s1", "p1", "Old group", "active", "not-json", "owner-p1");
    storage.sql.exec("INSERT INTO space_members(space_id,user_id,role) VALUES('s1','space-admin','admin')");
    const result = await call("POST", "/bot-sharing-migration/convert?space_id=s1&viewer_id=space-admin", {
      confirmation: "convert_legacy_sharing", limit: 1,
    });
    expect(await result.json()).toMatchObject({ processed: 1, quarantined: 1, converted: 0 });
    expect(storage.sql.exec<{ source_members_json: string }>(
      "SELECT source_members_json FROM bot_legacy_share_quarantine_members WHERE source_type='group_thread' AND source_id='legacy-malformed'").toArray())
      .toContainEqual({ source_members_json: "not-json" });
    expect(storage.sql.exec<{ group_project_ids: string | null }>("SELECT group_project_ids FROM threads WHERE id='legacy-malformed'").toArray()[0]?.group_project_ids).toBeNull();
  });

  it("requires explicit admin confirmation and caps each conversion batch at twenty sources", async () => {
    const { call, storage } = setup();
    storage.sql.exec("INSERT INTO space_members(space_id,user_id,role) VALUES('s1','space-admin','admin')");
    const path = "/bot-sharing-migration/convert?space_id=s1&viewer_id=space-admin";
    expect((await call("POST", path, { limit: 1 })).status).toBe(400);
    expect((await call("POST", path, { confirmation: "convert_legacy_sharing", limit: 21 })).status).toBe(400);
    expect((await call("POST", "/bot-sharing-migration/convert?space_id=s1&viewer_id=owner-p1", { confirmation: "convert_legacy_sharing" })).status).toBe(403);
    expect(storage.sql.exec<{ count: number }>("SELECT COUNT(*) AS count FROM bot_legacy_share_conversions").toArray()[0]?.count).toBe(0);
  });
});

describe("leaving the Space leaves groups (D04.M2.1)", () => {
  it("marks the departed owner's guest bot and pending invitation as left, and nobody else's", async () => {
    const { call, storage } = setup();
    const group = await call("POST", "/groups", { space_id: "s1", tenant_id: "t", host_bot_id: "p1", actor_user_id: "owner-p1", title: "Team" });
    const { thread } = await group.json() as { thread: { id: string } };
    for (const bot of ["p2", "p3"]) {
      expect((await call("POST", `/groups/${thread.id}/invites`, { actor_user_id: "owner-p1", member_bot_id: bot, requested_preset: "read_only" })).status).toBe(201);
    }
    expect((await call("DELETE", "/members/owner-p2?space_id=s1")).status).toBe(200);
    const rows = queryAll(storage.sql as never, "SELECT member_bot_id,status FROM bot_group_memberships WHERE group_thread_id=? ORDER BY member_bot_id", thread.id);
    expect(rows).toEqual([
      { member_bot_id: "p1", status: "accepted" },
      { member_bot_id: "p2", status: "left" },
      { member_bot_id: "p3", status: "pending" },
    ]);
  });
});
