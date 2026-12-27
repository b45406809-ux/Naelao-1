import { describe, expect, it } from "vitest";
import { applyMigrations, type SqlStorage } from "@naelao/db";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { excerptFor, searchMessages } from "./message-search.js";
import { SpaceDO, SPACE_DO_MIGRATIONS } from "./SpaceDO.js";

// D05.M4.5-6: word forms are found, and a search reaches only the chats the conversation may reach.
describe("searching a bot's chats", () => {
  it("keeps owner, customer and group conversations apart", async () => {
    const storage = createDOStorage();
    applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, SPACE_DO_MIGRATIONS);
    const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "d05-search" } as never);
    storage.sql.exec("INSERT INTO projects(id,space_id,name,visibility,status,default_agent_id,created_at) VALUES('p1','s1','Shop','public','active','a1','2026-01-01T00:00:00Z')");
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await space.fetch(new Request(`http://space${path}`, { method, body: body ? JSON.stringify(body) : undefined }));
      return { status: res.status, json: await res.json() as Record<string, any> };
    };
    const chat = async (id: string, thread: Record<string, unknown>, who: string, text: string) => {
      await call("POST", "/threads", { id: `t-${id}`, space_id: "s1", project_id: "p1", ...thread });
      await call("POST", "/sessions", { id, space_id: "s1", tenant_id: "t1", thread_id: `t-${id}`, end_user_id: who });
      storage.sql.exec("INSERT INTO messages(id,session_id,role,content,created_at) VALUES(?,?,'user',?,'2026-01-01')", `m-${id}`, id, text);
    };
    const owner = { created_by: "alex", thread_tier: "tier_4_scratchpad" };
    const customer = { created_by: null, thread_tier: "tier_2_task", thread_kind: "channel" };
    await chat("o1", owner, "alex", "hello");
    await chat("o2", owner, "alex", "send the invoice on Friday");
    await chat("g1", { created_by: "alex", thread_tier: "tier_1_team" }, "alex", "group invoice talk");
    await chat("c1", customer, "+1555", "my invoice is wrong");
    await chat("c2", customer, "+1999", "another invoice question");
    const find = async (session: string, user: string, q = "invoicing") => (await call("GET",
      `/projects/p1/memory/messages?session_id=${session}&user_id=${user}&q=${encodeURIComponent(q)}`)).json.data.map((row: any) => row.session_id).sort();
    expect(await find("o1", "alex")).toEqual(["o2"]);
    expect(await find("o1", "sam")).toEqual([]);
    expect(await find("g1", "alex")).toEqual(["g1"]);
    expect(await find("c1", "")).toEqual(["c1"]);
    storage.sql.exec("UPDATE messages SET content = 'nothing' WHERE id = 'm-o2'");
    expect(await find("o1", "alex")).toEqual([]);
    storage.sql.exec("INSERT INTO messages(id,session_id,role,content,created_at) VALUES('zh','o1','user','发布预算是一百美元','2026-01-02')");
    expect(await find("o1", "alex", "预算")).toEqual(["o1"]);
  });

  it("finds an answer that shares no word with the question before it, and ignores words that only ask", async () => {
    const storage = createDOStorage();
    applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, SPACE_DO_MIGRATIONS);
    const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "d05-search" } as never);
    for (const id of ["s", "another"]) await space.fetch(new Request("http://space/sessions", { method: "POST", body: JSON.stringify({ id, space_id: "s1", tenant_id: "t1" }) }));
    const add = (id: string, content: string, session = "s") => storage.sql.exec("INSERT INTO messages(id,session_id,role,content,created_at) VALUES(?,?,'user',?,'2026-01-01')", id, session, content);
    add("ask", "Which flour supplier should we use?");
    add("answer", "Moinho Alto, every time.");
    add("far", "Thanks, bye.");
    add("filler", "what did you do when the van was at the shop with the rest of us");
    add("elsewhere", "Moinho Alto is closed", "another");
    const found = searchMessages(storage.sql as never, "s", "u", "who was the flour supplier", 5).map((row) => row["message_id"]);
    expect(found).toEqual(["ask", "answer"]);
    expect(searchMessages(storage.sql as never, "s", "u", "what did you do", 5).length).toBeGreaterThan(0);
  });

  it("returns the part of a long message that matches, not only its beginning", () => {
    const long = `${"Here is some general advice. ".repeat(80)}The boiler code is 4471.${" And more advice.".repeat(80)}`;
    const cut = excerptFor(long, ["boiler", "code"]);
    expect(cut).toContain("The boiler code is 4471.");
    expect(cut.length).toBeLessThanOrEqual(1_002);
    expect(excerptFor("short", ["x"])).toBe("short");
    expect(excerptFor(long, ["absent"]).startsWith("Here is some general advice.")).toBe(true);
  });
});
