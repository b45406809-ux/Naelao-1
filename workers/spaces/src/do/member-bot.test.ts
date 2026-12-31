import { describe, expect, it } from "vitest";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { SpaceDO } from "./SpaceDO.js";

describe("a member's own bot", () => {
  it("is made once, is theirs alone, and does not open the Space bot to them", async () => {
    const storage = createDOStorage();
    const space = new SpaceDO({ storage, waitUntil: () => undefined } as never, { PLATFORM_SECRET: "member-bot-test" } as never);
    await space.fetch(new Request("http://space/"));
    storage.sql.exec("INSERT INTO spaces(id,name,space_type,depth) VALUES('s','S','business',0)");
    storage.sql.exec("INSERT INTO space_members(space_id,user_id,role) VALUES('s','ana','owner'),('s','ben','member'),('s','bea','member')");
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
});
