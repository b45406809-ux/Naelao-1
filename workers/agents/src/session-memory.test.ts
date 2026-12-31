// D05.M2.5 / 11.G2: the notes and vectors an agent session DO holds about one person can be exported and erased.
import { DatabaseSync } from "node:sqlite";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { mintInternalToken, signInternalRequest } from "@naelao/http";
import { initMemorySchema } from "./script-engine/memory-os.js";
import { handleSessionMemory, registerSessionMemoryRoutes } from "./session-memory.js";

const SECRET = "session-memory-secret";

function sqlite() {
  const db = new DatabaseSync(":memory:");
  return { exec: (query: string, ...params: unknown[]) => { const rows = db.prepare(query).all(...params as never[]); return { toArray: () => rows }; } };
}
function seeded() {
  const sql = sqlite();
  // node:sqlite runs one statement per prepare, which is what initMemorySchema issues.
  initMemorySchema(sql);
  for (const [id, user, text] of [["e-alex", "alex", "ALEX-NOTE"], ["e-sam", "sam", "SAM-NOTE"], ["e-none", "", "UNSCOPED-NOTE"]])
    sql.exec("INSERT INTO episodic_log (id, user_id, text) VALUES (?, ?, ?)", id, user, text);
  sql.exec("INSERT INTO structured_facts (id, user_id, entity, relation, attribute) VALUES ('f-alex','alex','a','is','ALEX-FACT'), ('f-sam','sam','s','is','SAM-FACT')");
  return sql;
}
const signed = async (url: string, tenant: string, body: unknown) => signInternalRequest(new Request(url, {
  method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": tenant, "x-naelao-internal-token": await mintInternalToken(SECRET, tenant) },
  body: JSON.stringify(body),
}), SECRET);
const ids = (sql: ReturnType<typeof sqlite>, table: string) => (sql.exec(`SELECT id FROM ${table} ORDER BY id`).toArray() as Array<{ id: string }>).map((r) => r.id);

async function ask(sql: ReturnType<typeof sqlite>, body: Record<string, unknown>, vectors = { deleteByIds: vi.fn(async (_ids: string[]) => ({})) }) {
  const res = await handleSessionMemory(sql, { PLATFORM_SECRET: SECRET, MEMORY_VECTORIZE: vectors }, await signed("http://agent-do/internal/session-memory", "t1", { tenantId: "t1", ...body }));
  return { status: res.status, json: await res.json() as Record<string, any>, vectors };
}

describe("one session DO", () => {
  it("exports only the person's rows, plus unscoped ones in a chat that is theirs alone", async () => {
    const shared = await ask(seeded(), { action: "export", userId: "alex", own: false });
    expect(JSON.stringify(shared.json)).toContain("ALEX-NOTE");
    expect(JSON.stringify(shared.json)).not.toMatch(/SAM-|UNSCOPED/);
    const own = await ask(seeded(), { action: "export", userId: "alex", own: true });
    expect(JSON.stringify(own.json)).toContain("UNSCOPED-NOTE");
    expect(JSON.stringify(own.json)).not.toContain("SAM-");
  });

  it("erases the person's notes, facts and vectors and leaves others", async () => {
    const sql = seeded();
    const { status, vectors } = await ask(sql, { action: "erase", userId: "alex", own: false });
    expect(status).toBe(200);
    expect(vectors.deleteByIds).toHaveBeenCalledWith(["e-alex"]);
    expect(ids(sql, "episodic_log")).toEqual(["e-none", "e-sam"]);
    expect(ids(sql, "structured_facts")).toEqual(["f-sam"]);
  });

  it("keeps the rows when the vectors cannot be removed, so it can be retried", async () => {
    const sql = seeded();
    await expect(ask(sql, { action: "erase", userId: "alex", own: true }, { deleteByIds: vi.fn(async () => { throw new Error("down"); }) })).rejects.toThrow("down");
    expect(ids(sql, "episodic_log")).toHaveLength(3);
  });

  it("refuses an unsigned call or another tenant, and creates no tables in an empty DO", async () => {
    const sql = sqlite();
    const env = { PLATFORM_SECRET: SECRET };
    expect((await handleSessionMemory(sql, env, new Request("http://agent-do/internal/session-memory", { method: "POST", body: "{}" }))).status).toBe(403);
    expect((await handleSessionMemory(sql, env, await signed("http://agent-do/internal/session-memory", "t1", { tenantId: "t2", action: "erase", userId: "a" }))).status).toBe(403);
    expect((await ask(sql, { action: "erase", userId: "alex", own: true })).status).toBe(200);
    expect(sql.exec("SELECT name FROM sqlite_master").toArray()).toEqual([]);
  });
});

describe("the internal route", () => {
  const app = () => {
    const visited: Array<[string, boolean]> = [];
    const hono = new Hono<{ Bindings: never }>();
    registerSessionMemoryRoutes(hono as never);
    const env = {
      PLATFORM_SECRET: SECRET,
      NAELAO_AGENT_DO: {
        idFromName: (name: string) => name,
        get: (name: string) => ({ fetch: async (request: Request) => {
          const body = await request.json() as { own: boolean };
          visited.push([name.replace(/^[0-9a-f]+:/, ""), body.own]);
          return Response.json(name.endsWith(":agent:s-own") ? { facts: [{ id: "f" }] } : {});
        } }),
      },
    };
    return { visited, call: (request: Request) => hono.fetch(request, env as never) };
  };

  it("visits every DO that can hold the person's memory and returns only the ones with something", async () => {
    const { visited, call } = app();
    const res = await call(await signed("http://agents/internal/session-memory", "t1", { tenantId: "t1", spaceId: "s1", userId: "alex", action: "export",
      base: true, sessions: [{ id: "s-own", own: true }, { id: "s-shared", own: false }], agentIds: ["bot2"], projects: [{ id: "p1", own: false }] }));
    expect(res.status).toBe(200);
    expect((await res.json() as { data: unknown[] }).data).toEqual([{ source: "chat:s-own", facts: [{ id: "f" }] }]);
    expect(Object.fromEntries(visited)).toEqual({
      "agent:s-own": true, "agent:s-own:voice-control": true, "agent:s-own:bot2": true,
      "agent:s-shared": false, "agent:s-shared:voice-control": false, "agent:s-shared:bot2": false,
      "agent:s1:naelao-agent": false, "agent:s1:bot2": false, "actor:space:s1": false, "actor:project:s1:p1": false, "actor:personal:s1:alex": true,
    });
  });

  it("refuses an unsigned caller", async () => {
    expect((await app().call(new Request("http://agents/internal/session-memory", { method: "POST", body: "{}" }))).status).toBe(403);
  });
});
