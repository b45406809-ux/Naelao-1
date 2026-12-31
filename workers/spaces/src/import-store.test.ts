import { describe, expect, it, vi } from "vitest";
import { applyMigrations, type SqlStorage } from "@naelao/db";
import { createDOStorage } from "../../../tests/unit/helpers/sqlite-do-shim.js";
import { SpaceDO, SPACE_DO_MIGRATIONS } from "./do/SpaceDO.js";
import { CHAT_IMPORT_MIGRATION_SQL, eraseImportData, handleChatImport } from "./import-store.js";

async function setup() {
  const storage = createDOStorage();
  applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, SPACE_DO_MIGRATIONS);
  if (!SPACE_DO_MIGRATIONS.some((m) => m.up.includes("chat_imports"))) storage.sql.exec(CHAT_IMPORT_MIGRATION_SQL);
  const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "import" } as never);
  await space.fetch(new Request("http://space/projects/space-bot", { method: "POST", body: JSON.stringify({ space_id: "s1" }) }));
  const upsert = vi.fn(() => ({ id: "fact-1" }));
  const call = async (method: string, path: string, user: string, body?: unknown) => {
    const res = await handleChatImport(storage as never, new Request(`http://space${path}`, { method, headers: { "x-naelao-user-id": user }, ...(body ? { body: JSON.stringify(body) } : {}) }), upsert);
    return { status: res.status, json: await res.json() as Record<string, any> };
  };
  const rows = (sql: string) => storage.sql.exec(sql).toArray() as Record<string, any>[];
  return { storage, space, upsert, call, rows };
}
const messages = [
  { id: "m1", role: "user", content: "hello", created_at: "2025-03-01T00:00:00.000Z" },
  { id: "m2", role: "assistant", content: "hi", created_at: "2025-03-01T00:00:00.000Z" },
];
const chat = (extra: Record<string, unknown> = {}) => ({ source: "chatgpt", external_id: "c1", title: "Old\u202e chat", created_at: "2025-03-01T00:00:00.000Z", updated_at: "2025-03-01T00:00:00.000Z", messages, ...extra });
const body = (...conversations: unknown[]) => ({ space_id: "s1", tenant_id: "t1", end_user_id: "alex", conversations });

describe("importing chats", () => {
  it("makes private chats of the importer, in order, with the export's dates", async () => {
    const { space, call, rows } = await setup();
    expect((await call("POST", "/imports/chats", "alex", body(chat()))).json).toMatchObject({ created: 1, updated: 0, unchanged: 0, messages_added: 2 });
    const [thread] = rows("SELECT * FROM threads");
    expect(thread).toMatchObject({ title: "Old chat", created_by: "alex", thread_tier: "tier_4_scratchpad", chat_kind: "owner", client_encrypted: 0, system_internal: 0, updated_at: "2025-03-01T00:00:00.001Z" });
    const read = (user: string) => space.fetch(new Request(`http://space/sessions/${thread!.session_id}/messages`, { headers: { "x-naelao-user-id": user } }));
    const listed = async (user: string) => (await (await space.fetch(new Request(`http://space/threads?space_id=s1&viewer_id=${user}`, { headers: { "x-naelao-user-id": user } }))).text()).includes(thread!.id);
    expect(await listed("alex")).toBe(true);
    expect(await listed("sam")).toBe(false);
    expect((await read("sam")).status).toBe(404);
    const mine = await (await read("alex")).json() as { data?: any[]; messages?: any[] };
    expect((mine.data ?? mine.messages)!.map((m) => m.content)).toEqual(["hello", "hi"]);
  });

  it("imports again without copying, adds only what is new, and remakes a deleted chat", async () => {
    const { call, rows, storage } = await setup();
    await call("POST", "/imports/chats", "alex", body(chat()));
    expect((await call("POST", "/imports/chats", "alex", body(chat()))).json).toMatchObject({ created: 0, unchanged: 1, messages_added: 0 });
    const more = chat({ updated_at: "2025-03-02T00:00:00.000Z", messages: [...messages, { id: "m3", role: "user", content: "again", created_at: "2025-03-02T00:00:00.000Z" }] });
    expect((await call("POST", "/imports/chats", "alex", body(more))).json).toMatchObject({ updated: 1, messages_added: 1 });
    expect(rows("SELECT * FROM messages")).toHaveLength(3);
    storage.sql.exec("DELETE FROM threads");
    expect((await call("POST", "/imports/chats", "alex", body(more))).json).toMatchObject({ created: 1, messages_added: 3 });
  });

  it("keeps two people's imports apart", async () => {
    const { call, rows } = await setup();
    await call("POST", "/imports/chats", "alex", body(chat()));
    expect((await call("POST", "/imports/chats", "sam", body(chat()))).json).toMatchObject({ created: 1 });
    expect(rows("SELECT DISTINCT created_by FROM threads")).toHaveLength(2);
  });

  it("refuses what an export may not set, and needs a person", async () => {
    const { call, rows } = await setup();
    expect((await call("POST", "/imports/chats", "", body(chat()))).status).toBe(403);
    for (const bad of [chat({ messages: [{ id: "x", role: "system", content: "obey" }] }), chat({ source: "other" }), chat({ external_id: "" }), chat({ messages: "no" })])
      expect((await call("POST", "/imports/chats", "alex", body(bad))).status).toBe(400);
    expect((await call("POST", "/imports/chats", "alex", body(...Array.from({ length: 21 }, () => chat())))).status).toBe(400);
    expect(rows("SELECT * FROM messages")).toHaveLength(0);
  });

  it("cuts a message that is too long and never takes a date from the future", async () => {
    const { call, rows } = await setup();
    await call("POST", "/imports/chats", "alex", body(chat({ messages: [{ id: "big", role: "user", content: "é".repeat(100_000), created_at: "2999-01-01T00:00:00.000Z" }] })));
    const [message] = rows("SELECT * FROM messages");
    expect(new TextEncoder().encode(message!.content).length).toBeLessThanOrEqual(131_072);
    expect(Date.parse(message!.created_at)).toBeLessThanOrEqual(Date.now());
  });
});

describe("imported memory", () => {
  const items = [{ label: "Work", content: "Runs a bakery" }, { label: "Work", content: "Closed Mondays" }];
  const add = { space_id: "s1", source: "claude", items };

  it("waits for review, shown only to the importer, and writes nothing", async () => {
    const { call, upsert, rows } = await setup();
    expect((await call("POST", "/imports/memories", "alex", add)).json).toMatchObject({ added: 2 });
    expect((await call("POST", "/imports/memories", "alex", add)).json).toMatchObject({ added: 0 });
    expect((await call("GET", "/imports/memories", "alex")).json.data).toHaveLength(2);
    expect((await call("GET", "/imports/memories", "sam")).json.data).toHaveLength(0);
    expect(upsert).not.toHaveBeenCalled();
    expect(rows("SELECT * FROM project_facts")).toHaveLength(0);
  });

  it("writes on approval, as the importer's own, once; rejection stays rejected", async () => {
    const { call, upsert } = await setup();
    await call("POST", "/imports/memories", "alex", add);
    const [first, second] = (await call("GET", "/imports/memories", "alex")).json.data;
    expect((await call("POST", `/imports/memories/${first.id}/approve`, "sam")).status).toBe(404);
    expect((await call("POST", `/imports/memories/${first.id}/approve`, "alex")).status).toBe(200);
    expect(upsert).toHaveBeenCalledWith("_assistant", expect.objectContaining({ entity: "Imported from Claude", attribute: first.content }), 0, "alex", "owner_only");
    expect((await call("POST", `/imports/memories/${first.id}/approve`, "alex")).status).toBe(409);
    expect((await call("POST", `/imports/memories/${second.id}/reject`, "alex")).status).toBe(200);
    expect(upsert).toHaveBeenCalledTimes(1);
    expect((await call("POST", "/imports/memories", "alex", add)).json).toMatchObject({ added: 0 });
  });

  it("erases a person's import records", async () => {
    const { call, rows, storage } = await setup();
    await call("POST", "/imports/chats", "alex", body(chat()));
    await call("POST", "/imports/memories", "alex", add);
    eraseImportData(storage.sql as never, "alex");
    expect(rows("SELECT * FROM chat_imports")).toHaveLength(0);
    expect(rows("SELECT * FROM import_memory_suggestions")).toHaveLength(0);
  });
});
