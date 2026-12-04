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

type P = { id: string; name: string; role: string | null; visibility: string; default_agent_id: string | null; description?: string | null };

describe("Space bot project", () => {
  it("creates one undeletable, public Space bot per space and returns the same one again", async () => {
    const { call, storage } = setup();
    const first = await call("POST", "/projects/space-bot", { space_id: "s1" });
    expect(first.status).toBe(200);
    const bot = (await first.json()) as P;
    expect(bot).toMatchObject({ name: "Space", role: "space", visibility: "public", default_agent_id: "naelao-agent", description: "Your Space assistant. Chats are private to you." });
    storage.sql.exec("UPDATE projects SET description='legacy Space bot description' WHERE id=?", bot.id);
    const again = (await (await call("POST", "/projects/space-bot", { space_id: "s1" })).json()) as P;
    expect(again.id).toBe(bot.id);
    expect(again.description).toBe("Your Space assistant. Chats are private to you.");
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
    expect(bot).toMatchObject({ id: "gen", name: "Space", role: "space", description: "Your Space assistant. Chats are private to you." });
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

  it("lists only the current member's Space bot chats after legacy sharing is retired", async () => {
    const { call, storage } = setup();
    const bot = (await (await call("POST", "/projects/space-bot", { space_id: "s1" })).json()) as P;
    storage.sql.exec("INSERT INTO space_members(space_id,user_id,role) VALUES('s1','u1','member'),('s1','u2','admin')");
    storage.sql.exec("INSERT INTO bot_legacy_share_retirements(space_id,retired_by,retired_at) VALUES('s1','u2',?)", new Date().toISOString());
    const created = await call("POST", "/threads", { id: "u1-private", space_id: "s1", project_id: bot.id, created_by: "u1" });
    expect(created.status).toBe(201);

    const ownerList = await call("GET", `/threads?space_id=s1&project_id=${bot.id}&viewer_id=u1`);
    expect(ownerList.status).toBe(200);
    expect(await ownerList.json()).toMatchObject({ data: [expect.objectContaining({ id: "u1-private", thread_tier: "tier_4_scratchpad" })] });

    const otherMemberList = await call("GET", `/threads?space_id=s1&project_id=${bot.id}&viewer_id=u2`);
    expect(otherMemberList.status).toBe(200);
    expect(await otherMemberList.json()).toMatchObject({ data: [] });

    const outsiderList = await call("GET", `/threads?space_id=s1&project_id=${bot.id}&viewer_id=outsider`);
    expect(outsiderList.status).toBe(404);
  });

  it("limits canonical bot chat lists to owner chats and accepted groups without creating a team room", async () => {
    const { call, storage } = setup();
    storage.sql.exec("INSERT INTO projects(id,space_id,name,visibility,status,default_agent_id,created_at,created_by) VALUES('bot-1','s1','Bot','public','active','naelao-agent','2026-01-01T00:00:00Z','u1')");
    storage.sql.exec("INSERT INTO space_members(space_id,user_id,role) VALUES('s1','u1','member')");
    storage.sql.exec(`INSERT INTO threads(id,space_id,project_id,title,status,thread_kind,thread_tier,system_internal,created_by,created_at,updated_at)
      VALUES('owner-chat','s1','bot-1','Private','active','primary','tier_4_scratchpad',0,'u1','2026-01-01','2026-01-01'),
            ('other-chat','s1','bot-1','Other owner','active','primary','tier_4_scratchpad',0,'u2','2026-01-02','2026-01-02'),
            ('team-room','s1','bot-1','Legacy team','active','primary','tier_1_team',0,'u1','2026-01-03','2026-01-03'),
            ('customer-chat','s1','bot-1','Customer','active','primary','tier_3_consult',0,'u1','2026-01-04','2026-01-04'),
            ('internal-chat','s1','bot-1','Internal','active','primary','tier_4_scratchpad',1,'u1','2026-01-05','2026-01-05')`);

    const listed = await call("GET", "/threads?space_id=s1&project_id=bot-1&viewer_id=u1&bot_chat=true&include_system=true");
    expect(listed.status).toBe(200);
    expect(await listed.json()).toMatchObject({ data: [expect.objectContaining({ id: "owner-chat" })], count: 1 });
    expect(storage.sql.exec<{ id: string }>("SELECT id FROM threads WHERE project_id='bot-1' AND thread_tier='tier_1_team'").toArray().map((row) => row.id)).toEqual(["team-room"]);

    storage.sql.exec("DELETE FROM threads WHERE id='team-room'");
    const noBackfill = await call("GET", "/threads?space_id=s1&project_id=bot-1&viewer_id=u1&bot_chat=true");
    expect(noBackfill.status).toBe(200);
    expect(storage.sql.exec<{ id: string }>("SELECT id FROM threads WHERE project_id='bot-1' AND thread_tier='tier_1_team'").toArray()).toEqual([]);
  });

  it("keeps customer tier-3 threads visible while worker consultations remain internal", async () => {
    const { call, storage } = setup();
    storage.sql.exec("INSERT INTO space_members(space_id,user_id,role) VALUES('s1','u1','member')");
    const bot = (await (await call("POST", "/projects/space-bot", { space_id: "s1" })).json()) as P;
    const customer = await call("POST", "/threads", {
      id: "customer-call", space_id: "s1", project_id: bot.id, created_by: "u1",
      thread_kind: "channel", thread_tier: "tier_3_consult", system_internal: false,
    });
    expect(customer.status).toBe(201);
    expect(((await customer.json()) as { system_internal: number }).system_internal).toBe(0);
    const worker = await call("POST", "/threads", {
      id: "worker-consult", space_id: "s1", project_id: bot.id, created_by: "u1", thread_kind: "sub_agent",
    });
    expect(worker.status).toBe(201);
    expect(((await worker.json()) as { thread_tier: string; system_internal: number })).toMatchObject({
      thread_tier: "tier_3_consult", system_internal: 1,
    });
    const listed = (await (await call("GET", `/threads?space_id=s1&project_id=${bot.id}&viewer_id=u1&include_sub_threads=true`)).json()) as { data: Array<{ id: string }> };
    expect(listed.data.map((thread) => thread.id)).toContain("customer-call");
    expect(listed.data.map((thread) => thread.id)).not.toContain("worker-consult");
  });

  it("preserves the historical internal default for tier-3 threads without an explicit customer flag", async () => {
    const { call } = setup();
    const bot = (await (await call("POST", "/projects/space-bot", { space_id: "s1" })).json()) as P;
    const consultation = await call("POST", "/threads", {
      id: "legacy-consult", space_id: "s1", project_id: bot.id, created_by: "u1", thread_tier: "tier_3_consult",
    });
    expect(((await consultation.json()) as { system_internal: number }).system_internal).toBe(1);
    const listed = (await (await call("GET", `/threads?space_id=s1&project_id=${bot.id}&viewer_id=u1`)).json()) as { data: Array<{ id: string }> };
    expect(listed.data.map((thread) => thread.id)).not.toContain("legacy-consult");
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
