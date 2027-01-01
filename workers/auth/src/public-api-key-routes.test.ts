// 11.G7 public API key routes: owner-only create/list/revoke, hash-only storage, and an authorize call that
// enforces scope, revocation, expiry and a per-key daily request counter. Runs the real migrations in order
// (0001, 0002, 0030, 0356 and 0376) on node:sqlite through a D1-shaped adapter.
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { hashPassword, signJwt } from "@naelao/auth";
import authWorker from "./index.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
const MIG = (name: string) => readFileSync(fileURLToPath(new URL(`../../../infra/migrations/${name}`, import.meta.url)), "utf8");
const JWT_SECRET = "test-jwt-secret";
const PASSWORD = "builder-password-42";

function sqliteD1() {
  const db = new DatabaseSync(":memory:");
  for (const name of ["0001_users.sql", "0002_orgs.sql", "0030_token_version.sql", "0356_public_api_keys.sql", "0376_public_api_key_spaces.sql"]) db.exec(MIG(name));
  const d1 = {
    prepare(sql: string) {
      const stmt = db.prepare(sql);
      const make = (args: unknown[]) => ({
        bind: (...next: unknown[]) => make(next),
        async run() { const r = stmt.run(...(args as never[])); return { success: true, meta: { changes: Number(r.changes) } }; },
        async all() { return { results: stmt.all(...(args as never[])) }; },
        async first() { return stmt.get(...(args as never[])) ?? null; },
      });
      return make([]);
    },
    async batch() { return []; },
  };
  return { db, d1: d1 as unknown as D1Database };
}

async function seed(db: InstanceType<typeof DatabaseSync>) {
  const hash = JSON.stringify(await hashPassword(PASSWORD));
  db.exec(`INSERT INTO orgs (id, name, owner_id) VALUES ('org-1', 'Test Org', 'user-1'), ('org-2', 'Other Org', 'user-2')`);
  const user = db.prepare("INSERT INTO users (id, email, password_hash, org_id, status) VALUES (?, ?, ?, ?, 'active')");
  user.run("user-1", "owner@example.com", hash, "org-1");
  user.run("user-2", "other@example.com", hash, "org-2");
  const member = db.prepare("INSERT INTO org_members (org_id, user_id, role, joined_at) VALUES (?, ?, ?, datetime('now'))");
  member.run("org-1", "user-1", "owner");
  member.run("org-2", "user-2", "owner");
}

const session = (sub: string, tid: string, role: string) =>
  signJwt({ sub, tid, email: `${sub}@example.com`, role: role as "owner", scopes: ["api:access"], tv: 0 }, JWT_SECRET, 900);

async function call(d1: D1Database, method: string, path: string, auth?: string, body?: unknown): Promise<Response> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (auth) headers.authorization = auth.startsWith("Bearer ") ? auth : `Bearer ${auth}`;
  const env = { ENVIRONMENT: "test", JWT_SECRET, JWT_EXPIRY_SECONDS: "900", PLATFORM_SECRET: "test-platform-secret", PLATFORM_DB: d1 };
  const execCtx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
  return (authWorker as unknown as { fetch: (r: Request, e: unknown, c: ExecutionContext) => Promise<Response> })
    .fetch(new Request(`https://auth.naelao.test${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), env, execCtx);
}

describe("11.G7 public API key routes", () => {
  it("lets the owner create a key, returns the plaintext once, and stores only the hash", async () => {
    const { db, d1 } = sqliteD1();
    await seed(db);
    const res = await call(d1, "POST", "/api-keys", await session("user-1", "org-1", "owner"), { name: "CI bot", scopes: ["bots:read"] });
    expect(res.status).toBe(201);
    const created = (await res.json()) as { id: string; plaintext: string; key_prefix: string; scopes: string[] };
    expect(created.plaintext.startsWith("nak_pak_")).toBe(true);
    expect(created.scopes).toEqual(["bots:read"]);
    const row = db.prepare("SELECT key_hash, key_prefix, tenant_id FROM public_api_keys WHERE id = ?").get(created.id) as { key_hash: string; key_prefix: string; tenant_id: string };
    expect(row.key_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(row)).not.toContain(created.plaintext.split(".")[1]!);
    expect(row.key_prefix).toBe(created.key_prefix);
    expect(row.tenant_id).toBe("org-1");
  });

  it("refuses key creation for admins, and refuses unknown scopes for the owner", async () => {
    const { db, d1 } = sqliteD1();
    await seed(db);
    db.exec("UPDATE org_members SET role = 'admin' WHERE user_id = 'user-1'");
    expect((await call(d1, "POST", "/api-keys", await session("user-1", "org-1", "admin"), { name: "x", scopes: ["bots:read"] })).status).toBe(403);
    db.exec("UPDATE org_members SET role = 'owner' WHERE user_id = 'user-1'");
    expect((await call(d1, "POST", "/api-keys", await session("user-1", "org-1", "owner"), { name: "x", scopes: ["admin:everything"] })).status).toBe(400);
  });

  it("lists only the caller's tenant keys without secrets, and revokes only inside the tenant", async () => {
    const { db, d1 } = sqliteD1();
    await seed(db);
    const owner = await session("user-1", "org-1", "owner");
    const other = await session("user-2", "org-2", "owner");
    const created = (await (await call(d1, "POST", "/api-keys", owner, { name: "mine", scopes: ["usage:read"] })).json()) as { id: string; plaintext: string };
    await call(d1, "POST", "/api-keys", other, { name: "theirs", scopes: ["usage:read"] });
    const list = (await (await call(d1, "GET", "/api-keys", owner)).json()) as { keys: Array<Record<string, unknown>> };
    expect(list.keys.map((k) => k.name)).toEqual(["mine"]);
    expect(JSON.stringify(list)).not.toContain("key_hash");
    expect(JSON.stringify(list)).not.toContain(created.plaintext);
    expect((await call(d1, "DELETE", `/api-keys/${created.id}`, other)).status).toBe(404);
    expect((await call(d1, "DELETE", `/api-keys/${created.id}`, owner)).status).toBe(200);
    const after = await call(d1, "POST", "/api-keys/authorize", created.plaintext, { scope: "usage:read" });
    expect(await after.json()).toMatchObject({ ok: false, reason: "revoked" });
  });

  it("authorizes a key for its scope, refuses other scopes, and enforces the per-key daily limit", async () => {
    const { db, d1 } = sqliteD1();
    await seed(db);
    const owner = await session("user-1", "org-1", "owner");
    const created = (await (await call(d1, "POST", "/api-keys", owner, { name: "metered", scopes: ["bots:read"], daily_request_limit: 2 })).json()) as { plaintext: string };
    expect(await (await call(d1, "POST", "/api-keys/authorize", created.plaintext, { scope: "bots:read" })).json()).toMatchObject({ ok: true, tenantId: "org-1", scopes: ["bots:read"] });
    expect(await (await call(d1, "POST", "/api-keys/authorize", created.plaintext, { scope: "bots:read" })).json()).toMatchObject({ ok: true });
    const third = await call(d1, "POST", "/api-keys/authorize", created.plaintext, { scope: "bots:read" });
    expect(third.status).toBe(429);
    expect(await third.json()).toMatchObject({ error_code: "public_api_key_daily_limit" });
    const usage = db.prepare("SELECT request_count FROM public_api_key_usage").get() as { request_count: number };
    expect(usage.request_count).toBe(2);
    expect(await (await call(d1, "POST", "/api-keys/authorize", created.plaintext, { scope: "messages:send" })).json()).toMatchObject({ ok: false, reason: "scope_denied" });
  });
});
