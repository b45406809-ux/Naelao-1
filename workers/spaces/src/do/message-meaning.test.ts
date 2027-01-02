import { describe, expect, it, vi } from "vitest";
import { applyMigrations, queryAll, type SqlStorage } from "@naelao/db";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { SpaceDO, SPACE_DO_MIGRATIONS } from "./SpaceDO.js";
import { MEANING_MODEL, searchByMeaning } from "./message-meaning.js";

// A made-up embedding: one dimension per topic, so "car" and "vehicle" are close though they share no word.
const TOPICS = [/car|vehicle/i, /bread|bakery/i, /flight|plane/i];
const vectorFor = (text: string) => [...TOPICS.map((topic) => (topic.test(text) ? 1 : 0)), 0.1];
const fake = (sent: Array<{ body: Record<string, unknown> }> = [], during?: () => void) => vi.fn(async (_url: unknown, init?: RequestInit) => {
  const body = JSON.parse(String(init?.body)) as { input: string[] };
  sent.push({ body });
  during?.();
  return Response.json({ data: body.input.map((text, index) => ({ index, embedding: vectorFor(text) })),
    usage: { total_tokens: 10 * body.input.length, cost: 0.000001 * body.input.length } });
}) as unknown as typeof fetch;

async function space() {
  const storage = createDOStorage();
  applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, SPACE_DO_MIGRATIONS);
  const object = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "meaning" } as never);
  const sql = storage.sql as never;
  storage.sql.exec("INSERT INTO projects(id,space_id,name,visibility,status,default_agent_id,created_at) VALUES('p','space','P','public','active','a','2026-01-01T00:00:00Z')");
  const post = (to: string, body: unknown) => object.fetch(new Request(`http://space${to}`, { method: "POST", body: JSON.stringify(body) }));
  const chat = async (id: string, owner: string, ...messages: string[]) => {
    await post("/threads", { id: `t-${id}`, space_id: "space", project_id: "p", created_by: owner, thread_tier: "tier_4_scratchpad" });
    await post("/sessions", { id, space_id: "space", tenant_id: "t", thread_id: `t-${id}`, end_user_id: owner });
    storage.sql.exec("UPDATE threads SET chat_kind='owner', created_by=?, session_id=? WHERE id=?", owner, id, `t-${id}`);
    messages.forEach((content, n) => storage.sql.exec("INSERT INTO messages(id,session_id,role,content,created_at) VALUES(?,?,'user',?,?)", `${id}-${n}`, id, content, n + 1));
  };
  const saved = () => queryAll<{ n: number }>(sql, "SELECT COUNT(*) AS n FROM message_vectors")[0]!.n;
  const route = (env: Record<string, string>, query: string) => new SpaceDO({ storage } as never, { PLATFORM_SECRET: "meaning", ...env } as never)
    .fetch(new Request(`http://space/projects/p/memory/messages?session_id=now&user_id=me&q=vehicle${query}`));
  return { sql, storage, chat, saved, route };
}
const search = (sql: never, doFetch: typeof fetch, query = "which vehicle do I drive") =>
  searchByMeaning(sql, "key", "now", "me", query, 5, doFetch) as Promise<Array<Record<string, unknown>>>;

describe("search by meaning", () => {
  it("finds a message that shares no word with the question, and asks only for private hosts", async () => {
    const { sql, chat, saved } = await space();
    await chat("now", "me", "hello there");
    await chat("old", "me", "my car is a blue Volvo", "the bakery opens early");
    const sent: Array<{ body: Record<string, unknown> }> = [];
    expect((await search(sql, fake(sent)))[0]!["message_id"]).toBe("old-0");
    expect(sent.every(({ body }) => body["model"] === MEANING_MODEL && JSON.stringify(body["provider"]) === '{"zdr":true,"data_collection":"deny"}')).toBe(true);
    expect(saved()).toBe(3);
    // A second search embeds only the question.
    const again: Array<{ body: Record<string, unknown> }> = [];
    await search(sql, fake(again));
    expect(again.map(({ body }) => (body["input"] as string[]).length)).toEqual([1]);
  });

  it("never embeds or returns another person's chat, or an encrypted one", async () => {
    const { sql, storage, chat } = await space();
    await chat("now", "me", "hello there");
    await chat("theirs", "someone", "their car is red");
    await chat("secret", "me", "ciphertext about a car");
    storage.sql.exec("UPDATE threads SET client_encrypted=1 WHERE session_id='secret'");
    const sent: Array<{ body: Record<string, unknown> }> = [];
    const found = await search(sql, fake(sent));
    expect(JSON.stringify(sent)).not.toMatch(/their car|ciphertext/);
    expect(found.map((row) => row["session_id"])).toEqual(expect.not.arrayContaining(["theirs", "secret"]));
  });

  it("drops saved embeddings with their message, and when it is rewritten", async () => {
    const { sql, storage, chat, saved } = await space();
    await chat("now", "me", "my car is blue", "my flight is at noon");
    await search(sql, fake());
    expect(saved()).toBe(2);
    storage.sql.exec("UPDATE messages SET content='[removed]' WHERE id='now-0'");
    expect(saved()).toBe(1);
    storage.sql.exec("DELETE FROM messages WHERE session_id='now'");
    expect(saved()).toBe(0);
  });

  it("saves nothing for a message deleted while it was being embedded", async () => {
    const { sql, storage, chat, saved } = await space();
    await chat("now", "me", "my car is blue");
    const found = await search(sql, fake([], () => storage.sql.exec("DELETE FROM messages WHERE id='now-0'")));
    expect(saved()).toBe(0);
    expect(found).toEqual([]);
  });

  it("sends nothing unless the switch is on and the run may embed", async () => {
    const { chat, route, saved } = await space();
    await chat("now", "me", "my car is blue");
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(fake());
    try {
      const on = { CHAT_MEANING_SEARCH: "true", OPENROUTER_API_KEY: "k" };
      await route({ OPENROUTER_API_KEY: "k" }, "&meaning=1");
      await route(on, "");
      await route({ ...on, DATA_JURISDICTION: "eu" }, "&meaning=1");
      expect(spy).not.toHaveBeenCalled();
      const body = await (await route(on, "&meaning=1")).json() as { data: unknown[] };
      expect(body.data).toHaveLength(1);
      expect(saved()).toBe(1);
    } finally { spy.mockRestore(); }
  });

  it("keeps word search when embedding fails or the key has run out", async () => {
    const { sql, chat } = await space();
    await chat("now", "me", "my car is blue");
    for (const doFetch of [
      (async () => new Response("no credits", { status: 402 })) as typeof fetch,
      (async () => { throw new Error("offline"); }) as typeof fetch,
    ]) {
      expect((await search(sql, doFetch, "what colour is my car")).map((row) => row["message_id"])).toEqual(["now-0"]);
    }
  });

  it("adds up what every request cost, also when the question's own request fails", async () => {
    const { sql, chat } = await space();
    await chat("now", "me", "my car is blue", "my flight is at noon");
    const spent = { tokens: 0, usd: 0 };
    await searchByMeaning(sql, "key", "now", "me", "vehicle", 5, fake(), spent);
    expect(spent.tokens).toBe(30);
    expect(spent.usd).toBeCloseTo(0.000003, 9);

    await chat("old", "me", "the bakery opens early");
    const ok = fake();
    const questionFails = (async (url: string, init: RequestInit) =>
      String(init.body).includes('"input":["vehicle"]') ? new Response("", { status: 500 }) : ok(url, init)) as unknown as typeof fetch;
    const again = { tokens: 0, usd: 0 };
    await searchByMeaning(sql, "key", "now", "me", "vehicle", 5, questionFails, again);
    expect(again.tokens).toBe(10);
  });

  it("reaches only the current chat from a group, an outsider, or with no person named", async () => {
    const { sql, storage, chat } = await space();
    await chat("now", "me", "hello there");
    await chat("old", "me", "my car is a blue Volvo");
    const sessions = async (session: string, user: string) => [...new Set(((await searchByMeaning(sql, "key", session, user, "vehicle", 10, fake())) as Array<Record<string, unknown>>).map((row) => row["session_id"]))];
    expect(await sessions("now", "me")).toContain("old");
    // Someone else in this chat, or nobody: never the owner's other chats.
    expect(await sessions("now", "guest")).toEqual(["now"]);
    expect(await sessions("now", "")).toEqual(["now"]);
    storage.sql.exec("UPDATE threads SET chat_kind='group' WHERE id='t-now'");
    expect(await sessions("now", "me")).toEqual(["now"]);
  });
});
