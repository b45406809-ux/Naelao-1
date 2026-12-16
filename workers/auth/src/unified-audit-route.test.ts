// 11.G12 unified audit route: GET /audit returns the caller's tenant timeline of owner-facing events to owners and
// admins only. Runs the real migrations in order (0001, 0002, 0030, 0005, 0009, 0355) on node:sqlite.
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { hashPassword, signJwt } from "@naelao/auth";
import authWorker from "./index.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
const MIG = (name: string) => readFileSync(fileURLToPath(new URL(`../../../infra/migrations/${name}`, import.meta.url)), "utf8");
const JWT_SECRET = "test-jwt-secret";

function sqliteD1() {
  const db = new DatabaseSync(":memory:");
  for (const name of ["0001_users.sql", "0002_orgs.sql", "0030_token_version.sql", "0005_audit.sql", "0009_audit_log_v2.sql", "0355_audit_log_writer_columns.sql"]) db.exec(MIG(name));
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

async function seed(db: InstanceType<typeof DatabaseSync>, role: string) {
  const hash = JSON.stringify(await hashPassword("builder-password-42"));
  db.exec(`INSERT INTO orgs (id, name, owner_id) VALUES ('org-1', 'Test Org', 'user-1'), ('org-2', 'Other Org', 'user-2')`);
  const user = db.prepare("INSERT INTO users (id, email, password_hash, org_id, status) VALUES (?, ?, ?, ?, 'active')");
  user.run("user-1", "owner@example.com", hash, "org-1");
  user.run("user-2", "other@example.com", hash, "org-2");
  const member = db.prepare("INSERT INTO org_members (org_id, user_id, role, joined_at) VALUES (?, ?, ?, datetime('now'))");
  member.run("org-1", "user-1", role);
  member.run("org-2", "user-2", "owner");
  const audit = db.prepare("INSERT INTO audit_log (id, tenant_id, event_type, actor_id, resource_type, resource_id, event_data, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
  audit.run("a1", "org-1", "member_added", "user-1", "space_member", "space-1", '{"role":"viewer"}', "2026-12-16 10:00:00");
  audit.run("a2", "org-1", "invoice_paid", "user-1", "billing", "inv-1", '{"amount":1200}', "2026-12-16 10:01:00");
  audit.run("a3", "org-1", "message_received", "user-1", "chat", "chat-1", "{}", "2026-12-16 10:02:00");
  audit.run("b1", "org-2", "member_added", "user-2", "space_member", "space-9", "{}", "2026-12-16 10:03:00");
}

const session = (sub: string, tid: string) =>
  signJwt({ sub, tid, email: `${sub}@example.com`, role: "owner", scopes: ["api:access"], tv: 0 }, JWT_SECRET, 900);

async function get(d1: D1Database, path: string, auth?: string): Promise<Response> {
  const headers: Record<string, string> = {};
  if (auth) headers.authorization = `Bearer ${auth}`;
  const env = { ENVIRONMENT: "test", JWT_SECRET, JWT_EXPIRY_SECONDS: "900", PLATFORM_SECRET: "test-platform-secret", PLATFORM_DB: d1 };
  const execCtx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
  return (authWorker as unknown as { fetch: (r: Request, e: unknown, c: ExecutionContext) => Promise<Response> })
    .fetch(new Request(`https://auth.naelao.test${path}`, { method: "GET", headers }), env, execCtx);
}

describe("11.G12 GET /audit", () => {
  it("returns the caller's tenant owner-facing events to an owner, newest first", async () => {
    const { db, d1 } = sqliteD1();
    await seed(db, "owner");
    const res = await get(d1, "/audit", await session("user-1", "org-1"));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { events: Array<{ id: string; event_data: unknown }>; next_cursor: string | null };
    expect(body.events.map((e) => e.id)).toEqual(["a2", "a1"]);
    expect(body.events[0]!.event_data).toEqual({ amount: 1200 });
    expect(JSON.stringify(body)).not.toContain("space-9");
    expect(body.next_cursor).toBeNull();
  });

  it("lets an admin read it and refuses a member", async () => {
    const { db, d1 } = sqliteD1();
    await seed(db, "admin");
    expect((await get(d1, "/audit", await session("user-1", "org-1"))).status).toBe(200);
    db.exec("UPDATE org_members SET role = 'member' WHERE user_id = 'user-1'");
    expect((await get(d1, "/audit", await session("user-1", "org-1"))).status).toBe(403);
  });

  it("refuses a request without a session", async () => {
    const { db, d1 } = sqliteD1();
    await seed(db, "owner");
    expect((await get(d1, "/audit")).status).toBe(401);
  });

  it("filters by category, rejects unknown categories, and pages with a cursor without duplicates", async () => {
    const { db, d1 } = sqliteD1();
    await seed(db, "owner");
    const auth = await session("user-1", "org-1");
    const billing = (await (await get(d1, "/audit?category=billing", auth)).json()) as { events: Array<{ id: string }> };
    expect(billing.events.map((e) => e.id)).toEqual(["a2"]);
    expect((await get(d1, "/audit?category=chat", auth)).status).toBe(400);
    const first = (await (await get(d1, "/audit?limit=1", auth)).json()) as { events: Array<{ id: string }>; next_cursor: string | null };
    expect(first.events.map((e) => e.id)).toEqual(["a2"]);
    expect(first.next_cursor).toBeTruthy();
    const second = (await (await get(d1, `/audit?limit=1&cursor=${encodeURIComponent(first.next_cursor!)}`, auth)).json()) as { events: Array<{ id: string }>; next_cursor: string | null };
    expect(second.events.map((e) => e.id)).toEqual(["a1"]);
    expect(second.next_cursor).toBeNull();
  });
});
