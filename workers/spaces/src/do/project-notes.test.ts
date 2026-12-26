import { describe, expect, it } from "vitest";
import { applyMigrations, type SqlStorage } from "@naelao/db";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { SpaceDO, SPACE_DO_MIGRATIONS } from "./SpaceDO.js";

describe("a bot's notes across its chats", () => {
  it("are read back by the same person, never by a customer or a group", async () => {
    const storage = createDOStorage();
    applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, SPACE_DO_MIGRATIONS);
    const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "d05-notes" } as never);
    storage.sql.exec("INSERT INTO projects(id,space_id,name,visibility,status,default_agent_id,created_at) VALUES('p1','s1','Shop','public','active','a1','2026-01-01T00:00:00Z')");
    const call = async (method: string, path: string, body?: unknown) => (await space.fetch(new Request(`http://space${path}`, { method, body: body ? JSON.stringify(body) : undefined }))).json() as Promise<Record<string, any>>;
    const chat = async (id: string, thread: Record<string, unknown>, who: string) => {
      await call("POST", "/threads", { id: `t-${id}`, space_id: "s1", project_id: "p1", ...thread });
      await call("POST", "/sessions", { id, space_id: "s1", tenant_id: "t1", thread_id: `t-${id}`, end_user_id: who });
    };
    const owner = { created_by: "alex", thread_tier: "tier_4_scratchpad" };
    await chat("o1", owner, "alex"); await chat("o2", owner, "alex");
    await chat("c1", { created_by: null, thread_tier: "tier_2_task", thread_kind: "channel" }, "+1555");
    await chat("g1", { created_by: "alex", thread_tier: "tier_1_team" }, "alex");
    const note = (session: string, user: string, text: string) => call("POST", `/projects/p1/memory/notes?thread_id=${session}&user_id=${user}`, { text });
    const find = async (session: string, user: string) => ((await call("GET", `/projects/p1/memory/facts?thread_id=${session}&user_id=${user}&q=invoicing`)).notes ?? []).map((row: any) => row.text);
    const saved = await note("o1", "alex", "Alex sends the invoice on Fridays");
    await note("c1", "", "I never pay an invoice");
    expect(await find("o2", "alex")).toEqual(["Alex sends the invoice on Fridays"]);
    expect(await find("c1", "")).toEqual(["I never pay an invoice"]);
    expect(await find("g1", "alex")).toEqual([]);
    expect(await find("o2", "sam")).toEqual([]);
    await call("DELETE", `/projects/p1/memory/facts/${saved.id}?thread_id=o2&user_id=alex&role_rank=0`);
    expect(await find("o2", "alex")).toEqual([]);
  });
});
