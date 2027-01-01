// 11.G7 Space-bound public API keys: managed by the Space owner, limited per minute and per day, rotated in place.
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { mintInternalToken, signInternalRequest } from "@naelao/http";
import authWorker from "./index.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
const MIG = (name: string) => readFileSync(fileURLToPath(new URL(`../../../infra/migrations/${name}`, import.meta.url)), "utf8");
const SECRET = "test-platform-secret";

function setup() {
  const db = new DatabaseSync(":memory:");
  for (const name of ["0356_public_api_keys.sql", "0376_public_api_key_spaces.sql"]) db.exec(MIG(name));
  db.exec(`CREATE TABLE spaces (id TEXT PRIMARY KEY, tenant_id TEXT, product_id TEXT, status TEXT DEFAULT 'active');
    CREATE TABLE space_members (space_id TEXT, end_user_id TEXT, role TEXT, suspended_at TEXT);
    CREATE TABLE usage_events (org_id TEXT, run_id TEXT, charge_micros INTEGER, cost_credits INTEGER, decision TEXT, recorded_at TEXT);
    CREATE TABLE product_end_users (product_space_id TEXT, end_user_id TEXT, erasure_started_at TEXT, deleted_at TEXT);
    INSERT INTO spaces (id, tenant_id) VALUES ('space-a','t1'), ('space-b','t1'), ('space-x','t2');
    INSERT INTO space_members VALUES ('space-a','alice','owner',NULL), ('space-a','adam','admin',NULL), ('space-b','bob','owner',NULL), ('space-x','xena','owner',NULL);`);
  const d1 = {
    prepare(sql: string) {
      const stmt = db.prepare(sql);
      const make = (args: unknown[]): unknown => ({
        bind: (...next: unknown[]) => make(next),
        async run() { const r = stmt.run(...(args as never[])); return { success: true, meta: { changes: Number(r.changes) } }; },
        async all() { return { results: stmt.all(...(args as never[])) }; },
        async first() { return stmt.get(...(args as never[])) ?? null; },
      });
      return make([]);
    },
  } as unknown as D1Database;
  const env = { ENVIRONMENT: "test", JWT_SECRET: "j", PLATFORM_SECRET: SECRET, PLATFORM_DB: d1 };
  const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
  const send = (request: Request) => (authWorker as unknown as { fetch: (r: Request, e: unknown, c: ExecutionContext) => Promise<Response> }).fetch(request, env, ctx);
  // As the router forwards it: verified identity headers plus a signed internal token.
  const as = async (user: string, tenant: string, method: string, path: string, body?: unknown, role = "product_end_user") => {
    const request = new Request(`https://auth.test${path}`, { method, headers: { "content-type": "application/json", "x-naelao-tenant-id": tenant, "x-naelao-user-id": user, "x-naelao-role": role,
      "x-naelao-internal-token": await mintInternalToken(SECRET, tenant) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return send(await signInternalRequest(request, SECRET, "x-naelao-internal-token"));
  };
  const authorize = (key: string, scope = "messages:send") => send(new Request("https://auth.test/api-keys/authorize", { method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${key}` }, body: JSON.stringify({ scope }) }));
  return { db, as, authorize, send };
}

type Created = { id: string; plaintext: string };
const create = async (s: ReturnType<typeof setup>, over: Record<string, unknown> = {}) =>
  (await (await s.as("alice", "t1", "POST", "/spaces/space-a/api-keys", { name: "k", scopes: ["messages:send"], ...over })).json()) as Created;

describe("11.G7 Space public API keys", () => {
  it("is created by the Space owner only and binds the Space and bot", async () => {
    const s = setup();
    const body = { name: "k", scopes: ["messages:send"] };
    expect((await s.as("adam", "t1", "POST", "/spaces/space-a/api-keys", body)).status).toBe(403);
    expect((await s.as("bob", "t1", "POST", "/spaces/space-a/api-keys", body)).status).toBe(403);
    expect((await s.as("alice", "t2", "POST", "/spaces/space-a/api-keys", body)).status).toBe(403);
    expect((await s.as("alice", "t1", "POST", "/spaces/space-a/api-keys", body, "agent")).status).toBe(403);
    expect((await s.send(new Request("https://auth.test/spaces/space-a/api-keys", { headers: { "x-naelao-tenant-id": "t1", "x-naelao-user-id": "alice", "x-naelao-role": "product_end_user" } }))).status).toBe(401);
    const key = await create(s, { bot_id: "bot-1" });
    expect(await (await s.authorize(key.plaintext)).json()).toMatchObject({ ok: true, tenantId: "t1", space_id: "space-a", bot_id: "bot-1", created_by: "alice" });
  });

  it("shows and changes only this Space's keys", async () => {
    const s = setup();
    const key = await create(s);
    const other = (await (await s.as("bob", "t1", "GET", "/spaces/space-b/api-keys")).json()) as { keys: unknown[] };
    expect(other.keys).toEqual([]);
    for (const [method, suffix] of [["DELETE", ""], ["POST", "/rotate"], ["GET", "/usage"]] as const) {
      expect((await s.as("bob", "t1", method, `/spaces/space-b/api-keys/${key.id}${suffix}`)).status).toBe(404);
    }
    expect((await s.authorize(key.plaintext)).status).toBe(200);
    const list = await (await s.as("alice", "t1", "GET", "/spaces/space-a/api-keys")).text();
    expect(list).not.toContain(key.plaintext);
    expect(list).not.toContain("key_hash");
    expect(JSON.parse(list).keys[0]).toMatchObject({ id: key.id, used_today: 1 });
  });

  it("rotates in place, revokes, and reports usage per day", async () => {
    const s = setup();
    const key = await create(s);
    await s.authorize(key.plaintext);
    const rotated = (await (await s.as("alice", "t1", "POST", `/spaces/space-a/api-keys/${key.id}/rotate`)).json()) as Created;
    expect(rotated.id).toBe(key.id);
    expect((await s.authorize(key.plaintext)).status).toBe(401);
    expect((await s.authorize(rotated.plaintext)).status).toBe(200);
    const usage = (await (await s.as("alice", "t1", "GET", `/spaces/space-a/api-keys/${key.id}/usage`)).json()) as { days: Array<{ request_count: number }> };
    expect(usage.days.map(d => d.request_count)).toEqual([2]);
    expect((await s.as("alice", "t1", "DELETE", `/spaces/space-a/api-keys/${key.id}`)).status).toBe(200);
    expect((await s.authorize(rotated.plaintext)).status).toBe(401);
    expect((await s.as("alice", "t1", "POST", `/spaces/space-a/api-keys/${key.id}/rotate`)).status).toBe(404);
  });

  it("reports the credits this key's runs cost, per day", async () => {
    const s = setup();
    const key = await create(s);
    await s.authorize(key.plaintext);
    const today = new Date().toISOString();
    s.db.prepare("INSERT INTO public_api_chats (session_id, key_id, tenant_id, space_id, bot_id) VALUES ('chat-1', ?, 't1', 'space-a', 'bot-1'), ('chat-2', 'pak_other', 't1', 'space-a', 'bot-1')").run(key.id);
    s.db.exec("INSERT INTO public_api_runs (run_id, session_id, tenant_id) VALUES ('run-1','chat-1','t1'), ('run-2','chat-2','t1')");
    const spend = s.db.prepare("INSERT INTO usage_events (org_id, run_id, charge_micros, cost_credits, decision, recorded_at) VALUES (?, ?, ?, ?, ?, ?)");
    spend.run("t1", "run-1", 25_000, null, "charged", today);
    spend.run("t1", "run-1", null, 2, "allowed", today);
    spend.run("t1", "run-1", 90_000, null, "not_billable", today); // the Space's own OpenRouter key paid
    spend.run("t1", "run-2", 70_000, null, "charged", today); // another key's run
    spend.run("t2", "run-1", 70_000, null, "charged", today); // another tenant
    const usage = await (await s.as("alice", "t1", "GET", `/spaces/space-a/api-keys/${key.id}/usage`)).json();
    expect(usage).toEqual({ key_id: key.id, days: [{ usage_date: today.slice(0, 10), request_count: 1, credits: 4.5 }] });
  });

  it("enforces the per-minute limit without spending the daily allowance", async () => {
    const s = setup();
    const key = await create(s, { per_minute_limit: 2 });
    expect((await s.authorize(key.plaintext)).status).toBe(200);
    expect((await s.authorize(key.plaintext)).status).toBe(200);
    const third = await s.authorize(key.plaintext);
    expect(third.status).toBe(429);
    expect(await third.json()).toMatchObject({ reason: "minute_limit" });
    expect((s.db.prepare("SELECT request_count FROM public_api_key_usage").get() as { request_count: number }).request_count).toBe(2);
  });

  it("stops working when its creator no longer owns the Space", async () => {
    const s = setup();
    const key = await create(s);
    s.db.exec("UPDATE space_members SET role = 'member' WHERE end_user_id = 'alice'");
    expect((await s.authorize(key.plaintext)).status).toBe(401);
    s.db.exec("UPDATE space_members SET role = 'owner' WHERE end_user_id = 'alice'; INSERT INTO product_end_users VALUES ('space-a','alice','2026-01-01',NULL)");
    expect((await s.authorize(key.plaintext)).status).toBe(401);
  });
});
