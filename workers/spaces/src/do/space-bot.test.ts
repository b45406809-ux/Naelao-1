import { describe, expect, it } from "vitest";
import { applyMigrations, type SqlStorage } from "@naelao/db";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { SpaceDO, SPACE_DO_MIGRATIONS } from "./SpaceDO.js";

function setup() {
  const storage = createDOStorage();
  applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, SPACE_DO_MIGRATIONS);
  const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "space-bot-test" } as never);
  const call = (method: string, path: string, body?: unknown) =>
    space.fetch(new Request(`http://space${path}`, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined }));
  return { call, storage };
}

type P = { id: string; name: string; role: string | null; visibility: string; default_agent_id: string | null };

describe("Space bot project", () => {
  it("creates one undeletable, public Space bot per space and returns the same one again", async () => {
    const { call } = setup();
    const first = await call("POST", "/projects/space-bot", { space_id: "s1" });
    expect(first.status).toBe(200);
    const bot = (await first.json()) as P;
    expect(bot).toMatchObject({ name: "Space", role: "space", visibility: "public", default_agent_id: "naelao-agent" });
    const again = (await (await call("POST", "/projects/space-bot", { space_id: "s1" })).json()) as P;
    expect(again.id).toBe(bot.id);
    const other = (await (await call("POST", "/projects/space-bot", { space_id: "s2" })).json()) as P;
    expect(other.id).not.toBe(bot.id);

    for (const patch of [{ status: "archived" }, { visibility: "private" }]) {
      const res = await call("PATCH", `/projects/${bot.id}`, patch);
      expect(res.status).toBe(409);
      expect(((await res.json()) as { error_code: string }).error_code).toBe("space_bot_protected");
    }
    const renamed = await call("PATCH", `/projects/${bot.id}`, { description: "Mine" });
    expect(renamed.status).toBe(200);
  });

  it("adopts a legacy General project and lists the Space bot first", async () => {
    const { call, storage } = setup();
    storage.sql.exec("INSERT INTO projects(id,space_id,name,visibility,status,default_agent_id,created_at) VALUES('gen','s1','General','public','active','naelao-agent','2026-01-01T00:00:00Z')");
    storage.sql.exec("INSERT INTO projects(id,space_id,name,visibility,status,default_agent_id,created_at) VALUES('newer','s1','Newer','public','active','x','2026-06-01T00:00:00Z')");
    const bot = (await (await call("POST", "/projects/space-bot", { space_id: "s1" })).json()) as P;
    expect(bot).toMatchObject({ id: "gen", name: "Space", role: "space" });
    const list = (await (await call("GET", "/projects?space_id=s1&space_manager=1")).json()) as { data: P[] };
    expect(list.data[0]?.id).toBe("gen");
  });

  it("makes a member's primary Space bot thread private to them by default", async () => {
    const { call } = setup();
    const bot = (await (await call("POST", "/projects/space-bot", { space_id: "s1" })).json()) as P;
    const created = await call("POST", "/threads", { id: "t1", space_id: "s1", project_id: bot.id, created_by: "u1" });
    expect(((await created.json()) as { thread_tier: string }).thread_tier).toBe("tier_4_scratchpad");
    const mine = (await (await call("GET", `/threads?space_id=s1&project_id=${bot.id}&viewer_id=u1`)).json()) as { data: Array<{ id: string }> };
    expect(mine.data.map((t) => t.id)).toContain("t1");
    const theirs = (await (await call("GET", `/threads?space_id=s1&project_id=${bot.id}&viewer_id=u2`)).json()) as { data: Array<{ id: string }> };
    expect(theirs.data.map((t) => t.id)).not.toContain("t1");
    const shared = await call("POST", "/threads", { id: "t2", space_id: "s1", project_id: bot.id, created_by: "u1", thread_tier: "tier_1_team" });
    expect(((await shared.json()) as { thread_tier: string }).thread_tier).toBe("tier_1_team");
  });

  it("has no shared team room and resolves a thread by its session id", async () => {
    const { call, storage } = setup();
    const bot = (await (await call("POST", "/projects/space-bot", { space_id: "s1" })).json()) as P;
    await call("POST", "/threads", { id: "t1", space_id: "s1", project_id: bot.id, created_by: "u1" });
    storage.sql.exec("UPDATE threads SET session_id = 'sess-1' WHERE id = 't1'");
    const list = (await (await call("GET", `/threads?space_id=s1&project_id=${bot.id}&viewer_id=u1`)).json()) as { data: Array<{ id: string; thread_tier: string }> };
    expect(list.data.map((t) => t.thread_tier)).not.toContain("tier_1_team");
    const bySession = (await (await call("GET", "/threads?space_id=s1&session_id=sess-1&viewer_id=u1")).json()) as { data: Array<{ id: string }> };
    expect(bySession.data.map((t) => t.id)).toEqual(["t1"]);
    const hidden = (await (await call("GET", "/threads?space_id=s1&session_id=sess-1&viewer_id=u2")).json()) as { data: Array<{ id: string }> };
    expect(hidden.data).toEqual([]);
  });

  it("rejects a missing space_id", async () => {
    const { call } = setup();
    expect((await call("POST", "/projects/space-bot", {})).status).toBe(400);
  });
});
