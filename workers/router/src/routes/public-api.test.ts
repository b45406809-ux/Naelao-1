// 11.G7 the public API a Space key can call. A key reaches only its own Space, bot and the chats it opened.
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { verifyInternalRequest } from "@naelao/http";
import { publicApi } from "./public-api";
import { clearTenantStatusCacheForTests } from "../tenant-status";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
const MIG = (name: string) => readFileSync(fileURLToPath(new URL(`../../../../infra/migrations/${name}`, import.meta.url)), "utf8");
const SECRET = "platform-secret";

const KEYS: Record<string, Record<string, unknown>> = {
  "nak_pak_a.secretsecret": { key_id: "pak_a", tenantId: "t1", space_id: "space-a", bot_id: null, created_by: "alice", scopes: ["bots:read", "messages:send", "messages:read", "usage:read"] },
  "nak_pak_bot.secretsecret": { key_id: "pak_bot", tenantId: "t1", space_id: "space-a", bot_id: "bot-1", created_by: "alice", scopes: ["bots:read", "messages:send", "messages:read"] },
  "nak_pak_b.secretsecret": { key_id: "pak_b", tenantId: "t2", space_id: "space-b", bot_id: null, created_by: "bea", scopes: ["messages:send", "messages:read", "bots:read"] },
  "nak_pak_unbound.secretsecret": { key_id: "pak_u", tenantId: "t1", space_id: null, bot_id: null, created_by: "x", scopes: ["bots:read"] },
};
const BOTS: Record<string, string[]> = { "space-a": ["bot-1", "bot-2"], "space-b": ["bot-9"] };

function setup(opts: { tenantStatus?: string } = {}) {
  clearTenantStatusCacheForTests();
  const db = new DatabaseSync(":memory:");
  for (const name of ["0356_public_api_keys.sql", "0376_public_api_key_spaces.sql"]) db.exec(MIG(name));
  db.exec("CREATE TABLE usage_events (org_id TEXT, run_id TEXT, charge_micros INTEGER, cost_credits INTEGER, decision TEXT, recorded_at TEXT);");
  db.exec("INSERT INTO public_api_key_usage VALUES ('pak_a','t1','2026-01-01',7), ('pak_b','t2','2026-01-01',99)");
  const PLATFORM_DB = { prepare(sql: string) {
    if (sql.includes("FROM orgs")) return { bind: () => ({ first: async () => ({ status: opts.tenantStatus ?? "active", reseller_status: "active" }) }) };
    const stmt = db.prepare(sql);
    const make = (args: unknown[]): unknown => ({ bind: (...next: unknown[]) => make(next),
      async run() { const r = stmt.run(...(args as never[])); return { meta: { changes: Number(r.changes) } }; },
      async all() { return { results: stmt.all(...(args as never[])) }; },
      async first() { return stmt.get(...(args as never[])) ?? null; } });
    return make([]);
  } } as unknown as D1Database;

  const calls: Array<{ method: string; path: string; headers: Headers; body: string }> = [];
  let sessions = 0;
  const downstream = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const tenant = request.headers.get("x-naelao-tenant-id") ?? "";
    expect(await verifyInternalRequest(request.clone(), tenant, SECRET)).toBeTruthy();
    calls.push({ method: request.method, path: url.pathname, headers: request.headers, body: request.method === "GET" ? "" : await request.text() });
    const [, , space, kind, id] = url.pathname.split("/");
    if (kind === "projects") {
      if (!id) return Response.json({ data: (BOTS[space!] ?? []).map(b => ({ id: b, name: b, secret_prompt: "no" })) });
      return BOTS[space!]?.includes(id) ? Response.json({ id, name: id }) : Response.json({}, { status: 404 });
    }
    if (kind === "threads") return Response.json({ id: `thread-${++sessions}` }, { status: 201 });
    if (kind === "sessions" && !id) return Response.json({ id: `chat-${sessions}` }, { status: 201 });
    if (url.pathname.endsWith("/messages") && request.method === "POST") return Response.json({ id: "m1" }, { status: 201 });
    if (url.pathname.endsWith("/messages")) return Response.json({ data: [{ id: "m1", role: "user", content: "hi", metadata: "private" }] });
    if (url.pathname.endsWith("/agent/run")) return Response.json({ run_id: "run-1", status: "queued" }, { status: 202 });
    return Response.json({ id: "run-1", status: "complete", final_answer: "hello", react_steps: ["internal"] });
  };
  const AUTH_WORKER = { fetch: async (request: Request) => {
    const key = KEYS[request.headers.get("authorization")!.slice(7)];
    const { scope } = await request.json() as { scope: string };
    if (!key) return Response.json({ ok: false, reason: "unknown" }, { status: 401 });
    if (!(key.scopes as string[]).includes(scope)) return Response.json({ ok: false, reason: "scope_denied" }, { status: 403 });
    return Response.json({ ok: true, ...key });
  } };
  const env = { PLATFORM_SECRET: SECRET, PLATFORM_DB, AUTH_WORKER, SPACES_WORKER: { fetch: downstream }, AGENTS_WORKER: { fetch: downstream } };
  const call = (key: string | null, method: string, path: string, body?: unknown, extra: Record<string, string> = {}) =>
    publicApi.request(path, { method, headers: { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}), ...extra },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, env);
  return { calls, call, db };
}
const A = "nak_pak_a.secretsecret", BOT = "nak_pak_bot.secretsecret", B = "nak_pak_b.secretsecret";

describe("11.G7 public API", () => {
  it("sends a message to a bot and reads the reply, acting as the key's creator only", async () => {
    const s = setup();
    const sent = await s.call(A, "POST", "/bots/bot-1/messages", { message: "hi" }, { "x-naelao-tenant-id": "t2", "x-naelao-user-id": "mallory", "x-naelao-role": "owner" });
    expect(sent.status).toBe(202);
    expect(await sent.json()).toEqual({ chat_id: "chat-1", run_id: "run-1", status: "queued" });
    for (const c of s.calls) {
      expect(c.path.startsWith("/spaces/space-a/")).toBe(true);
      expect([c.headers.get("x-naelao-tenant-id"), c.headers.get("x-naelao-user-id"), c.headers.get("x-naelao-role")]).toEqual(["t1", "alice", "product_end_user"]);
      expect(c.headers.get("authorization")).toBeNull();
    }
    const reply = await s.call(A, "GET", "/bots/bot-1/chats/chat-1/runs/run-1");
    expect(await reply.json()).toEqual({ run_id: "run-1", status: "complete", reply: "hello" });
    const history = await s.call(A, "GET", "/bots/bot-1/chats/chat-1/messages");
    expect(await history.json()).toEqual({ messages: [{ id: "m1", role: "user", content: "hi" }] });
  });

  it("continues a chat it opened without opening another", async () => {
    const s = setup();
    await s.call(A, "POST", "/bots/bot-1/messages", { message: "one" });
    const before = s.calls.length;
    const again = await s.call(A, "POST", "/bots/bot-1/messages", { message: "two", chat_id: "chat-1" });
    expect(again.status).toBe(202);
    expect(s.calls.slice(before).map(c => c.path)).not.toContain("/spaces/space-a/threads");
  });

  it("isolates chats between keys, bots, Spaces and tenants", async () => {
    const s = setup();
    await s.call(A, "POST", "/bots/bot-1/messages", { message: "hi" });
    const before = s.calls.length;
    for (const [key, bot] of [[B, "bot-9"], [B, "bot-1"], [BOT, "bot-1"], [A, "bot-2"]] as const) {
      expect((await s.call(key, "GET", `/bots/${bot}/chats/chat-1/messages`)).status).toBe(404);
      expect((await s.call(key, "GET", `/bots/${bot}/chats/chat-1/runs/run-1`)).status).toBe(404);
      expect((await s.call(key, "POST", `/bots/${bot}/messages`, { message: "x", chat_id: "chat-1" })).status).toBe(404);
    }
    expect(s.calls.slice(before).filter(c => c.path.includes("/sessions"))).toEqual([]);
  });

  it("reads only runs this chat started (the run lookup downstream is Space-wide)", async () => {
    const s = setup();
    await s.call(A, "POST", "/bots/bot-1/messages", { message: "hi" });
    const before = s.calls.length;
    expect((await s.call(A, "GET", "/bots/bot-1/chats/chat-1/runs/someone-elses-run")).status).toBe(404);
    expect(s.calls.slice(before).some(c => c.path.includes("/agent/"))).toBe(false);
  });

  it("limits a bot key to its bot and every key to its Space", async () => {
    const s = setup();
    expect((await s.call(BOT, "POST", "/bots/bot-2/messages", { message: "x" })).status).toBe(404);
    expect((await s.call(A, "POST", "/bots/bot-9/messages", { message: "x" })).status).toBe(404);
    expect(s.calls.some(c => c.method === "POST")).toBe(false);
    expect(await (await s.call(BOT, "GET", "/bots")).json()).toEqual({ bots: [{ id: "bot-1", name: "bot-1" }] });
    expect(await (await s.call(A, "GET", "/bots")).json()).toEqual({ bots: [{ id: "bot-1", name: "bot-1" }, { id: "bot-2", name: "bot-2" }] });
  });

  it("reports only this key's usage", async () => {
    const s = setup();
    expect(await (await s.call(A, "GET", "/usage")).json()).toEqual({ key_id: "pak_a", days: [{ date: "2026-01-01", requests: 7, credits: 0 }] });
  });

  it("reports the credits this key's runs cost, per day", async () => {
    const s = setup();
    const today = new Date().toISOString();
    s.db.exec("INSERT INTO public_api_chats (session_id, key_id, tenant_id, space_id, bot_id) VALUES ('chat-9','pak_a','t1','space-a','bot-1')");
    s.db.exec("INSERT INTO public_api_runs (run_id, session_id, tenant_id) VALUES ('run-9','chat-9','t1')");
    s.db.prepare("INSERT INTO usage_events (org_id, run_id, charge_micros, decision, recorded_at) VALUES ('t1','run-9',15000,'charged',?)").run(today);
    const usage = await (await s.call(A, "GET", "/usage")).json() as { days: unknown[] };
    expect(usage.days).toEqual([{ date: today.slice(0, 10), requests: 0, credits: 1.5 }, { date: "2026-01-01", requests: 7, credits: 0 }]);
  });

  it("refuses missing, unknown, unbound and out-of-scope keys and suspended tenants", async () => {
    const s = setup();
    expect((await s.call(null, "GET", "/bots")).status).toBe(401);
    expect((await s.call("nak_pak_zz.secretsecret", "GET", "/bots")).status).toBe(401);
    expect((await s.call("nak_0123456789", "GET", "/bots")).status).toBe(401);
    expect((await s.call("nak_pak_unbound.secretsecret", "GET", "/bots")).status).toBe(403);
    expect((await s.call(B, "GET", "/usage")).status).toBe(403);
    expect(s.calls).toEqual([]);
    expect((await setup({ tenantStatus: "suspended" }).call(A, "GET", "/bots")).status).toBe(403);
  });

  it("validates the message", async () => {
    const s = setup();
    expect((await s.call(A, "POST", "/bots/bot-1/messages", {})).status).toBe(400);
    expect((await s.call(A, "POST", "/bots/bot-1/messages", { message: "x".repeat(40_000) })).status).toBe(413);
  });
});
