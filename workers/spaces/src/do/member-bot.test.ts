import { describe, expect, it } from "vitest";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { SpaceDO } from "./SpaceDO.js";

describe("a member's own bot", () => {
  it("is made once, is theirs alone, and does not open the Space bot to them", async () => {
    const storage = createDOStorage();
    const space = new SpaceDO({ storage, waitUntil: () => undefined } as never, { PLATFORM_SECRET: "member-bot-test" } as never);
    await space.fetch(new Request("http://space/"));
    storage.sql.exec("INSERT INTO spaces(id,name,space_type,depth) VALUES('s','S','business',0)");
    storage.sql.exec("INSERT INTO space_members(space_id,user_id,role) VALUES('s','ana','owner'),('s','ben','member'),('s','bea','member'),('s','cy','admin')");
    const post = async (path: string, body: unknown) => (await space.fetch(new Request(`http://space${path}`, { method: "POST", body: JSON.stringify(body) }))).json() as Promise<{ id: string; created?: boolean }>;
    const lead = await post("/projects/space-bot", { space_id: "s" });
    const ben = await post("/projects/member-bot", { space_id: "s", user_id: "ben", label: "Sam" });
    expect(await post("/projects/member-bot", { space_id: "s", user_id: "ben", label: "Sam" })).toMatchObject({ id: ben.id });
    const bea = await post("/projects/member-bot", { space_id: "s", user_id: "bea", label: "Sam" });
    expect(bea.id).not.toBe(ben.id);

    const access = async (bot: string, user: string) => ((await (await space.fetch(new Request(`http://space/projects/${bot}/assistant-access?user_id=${user}`))).json()) as { effective_role: string | null }).effective_role;
    expect(await access(ben.id, "ben")).toBe("owner");
    expect(await access(ben.id, "bea")).toBeNull();
    expect(await access(lead.id, "ben")).toBeNull();
    // Staging retires legacy public bots (RETIRE_PUBLIC_BOTS), which also takes the Space bot off a member's list.
    storage.sql.exec("INSERT INTO bot_legacy_share_retirements(space_id,retired_by,retired_at) VALUES('s','ana','now')");
    const listed = async (user: string) => ((await (await space.fetch(new Request(`http://space/projects?space_id=s&viewer_id=${user}`))).json()) as { data: Array<{ name: string }> }).data.map((bot) => bot.name);
    expect(await listed("ben")).toEqual(["Sam's assistant"]);
  });

  it("is closed to a Space admin, who can still see that it exists", async () => {
    const storage = createDOStorage();
    const space = new SpaceDO({ storage, waitUntil: () => undefined } as never, { PLATFORM_SECRET: "member-bot-test" } as never);
    await space.fetch(new Request("http://space/"));
    storage.sql.exec("INSERT INTO spaces(id,name,space_type,depth) VALUES('s','S','business',0)");
    storage.sql.exec("INSERT INTO space_members(space_id,user_id,role) VALUES('s','ana','owner'),('s','ben','member'),('s','cy','admin')");
    storage.sql.exec("INSERT INTO bot_legacy_share_retirements(space_id,retired_by,retired_at) VALUES('s','ana','now')");
    const send = (path: string, body?: unknown) => space.fetch(new Request(`http://space${path}`, body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }));
    const bot = ((await (await send("/projects/member-bot", { space_id: "s", user_id: "ben", label: "Ben" })).json()) as { id: string }).id;
    await send(`/projects/${bot}/memory/facts?user_id=ben`, { entity: "Ben", relation: "likes", attribute: "tea" });

    await send("/tasks", { space_id: "s", project_id: bot, title: "Ben's errand" });
    const tasksFor = async (user: string) => ((await (await send(`/tasks?space_id=s&viewer_id=${user}`)).json()) as { data: unknown[] }).data.length;
    expect([await tasksFor("cy"), await tasksFor("ben")]).toEqual([0, 1]);

    const seen = await (await send(`/projects/${bot}?viewer_id=cy&space_manager=1`)).json() as Record<string, unknown>;
    expect(seen["name"]).toBe("Ben's assistant");
    expect(seen["description"]).toBeUndefined();
    expect(seen["channel_config"]).toBeUndefined();
    for (const [user, open] of [["cy", false], ["ana", false], ["ben", true]] as const) {
      expect(await (await send(`/projects/${bot}/closed?user_id=${user}`)).json(), user).toEqual({ closed: !open });
      expect((await send(`/projects/${bot}/automation-access?space_id=s&user_id=${user}&space_manager=1`)).status, user).toBe(open ? 200 : 403);
      expect((await send(`/threads?space_id=s&project_id=${bot}&viewer_id=${user}&space_manager=1`)).status, user).toBe(open ? 200 : 404);
      const listed = await (await send(`/projects?space_id=s&viewer_id=${user}&openable=1`)).json() as { data: unknown[] };
      expect(listed.data.length, user).toBe(open ? 1 : 0);
    }
  });

  it("D35.05: its instructions and notes are closed to everyone else, admins included", async () => {
    const storage = createDOStorage();
    const space = new SpaceDO({ storage, waitUntil: () => undefined } as never, { PLATFORM_SECRET: "member-bot-test" } as never);
    await space.fetch(new Request("http://space/"));
    storage.sql.exec("INSERT INTO spaces(id,name,space_type,depth) VALUES('s','S','business',0)");
    storage.sql.exec("INSERT INTO space_members(space_id,user_id,role) VALUES('s','ana','owner'),('s','ben','member'),('s','bea','member'),('s','cy','admin')");
    const make = async (path: string, body: unknown) => ((await (await space.fetch(new Request(`http://space${path}`, { method: "POST", body: JSON.stringify(body) }))).json()) as { id: string }).id;
    const lead = await make("/projects/space-bot", { space_id: "s" });
    const own = await make("/projects/member-bot", { space_id: "s", user_id: "ben", label: "Ben" });
    const access = async (bot: string, user: string) => (await (await space.fetch(new Request(`http://space/projects/${bot}/files-access?user_id=${user}`))).json()) as { manage: boolean; log: boolean };
    expect(await access(own, "ben")).toMatchObject({ manage: true, log: true });
    for (const user of ["ana", "cy", "bea", ""]) expect(await access(own, user), user).toMatchObject({ manage: false, log: false });
    // The Space bot's files are for owners and admins, and its log (other people's chats) for nobody.
    for (const user of ["ana", "cy"]) expect(await access(lead, user), user).toMatchObject({ manage: true, log: false });
    for (const user of ["ben", "bea"]) expect(await access(lead, user), user).toMatchObject({ manage: false, log: false });
    expect(await access("missing", "ana")).toMatchObject({ manage: false });
  });
});
