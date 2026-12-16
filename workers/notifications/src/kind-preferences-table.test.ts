// D18.8.2 lead ruling (a): the per-kind channel preference rows live in `notification_kind_preferences`
// (migration 0354), not in `notification_preferences`, which migration 0317 already defines with a
// different (space_id, user_id) shape. The route and the dispatch gate run their real SQL against a
// SQLite database built from the migrations in order, so a table-name mismatch fails here.
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { mintInternalTokenV2 } from "@naelao/http";
import worker, { type NotificationsEnv } from "./index.js";
import { checkDispatchGate } from "./dispatch-gate.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
const migration = (name: string) => readFileSync(fileURLToPath(new URL(`../../../infra/migrations/${name}`, import.meta.url)), "utf8");
const SECRET = "synthetic-platform-secret";

/** A D1-shaped adapter over node:sqlite that also records every statement it runs. */
function sqliteD1(db: InstanceType<typeof DatabaseSync>) {
  const seen: string[] = [];
  const d1 = {
    prepare(sql: string) {
      seen.push(sql);
      const stmt = db.prepare(sql);
      return {
        bind(...args: unknown[]) {
          return {
            async run() { stmt.run(...(args as never[])); return { success: true, meta: { changes: 1 } }; },
            async all() { return { results: stmt.all(...(args as never[])) }; },
            async first() { return stmt.get(...(args as never[])) ?? null; },
          };
        },
      };
    },
  };
  return { d1: d1 as unknown as D1Database, seen };
}

function migratedDb() {
  const db = new DatabaseSync(":memory:");
  db.exec(migration("0317_notification_preferences.sql"));
  db.exec(migration("0354_notification_kind_preferences.sql"));
  return db;
}

const env = (d1: D1Database) => ({ ENVIRONMENT: "test", PLATFORM_SECRET: SECRET, WEBHOOK_SIGNING_SECRET: "test-secret", RESEND_API_KEY: "test-key", RESEND_API_URL: "https://resend.test", PLATFORM_DB: d1 }) as unknown as NotificationsEnv;

async function call(d1: D1Database, method: string, path: string, tenant: string, body?: unknown) {
  const text = body === undefined ? "" : JSON.stringify(body);
  const token = await mintInternalTokenV2(SECRET, { tenantId: tenant, userId: "", role: "", method, path, body: text });
  return worker.fetch!(new Request(`https://notifications${path}`, {
    method, headers: { "content-type": "application/json", "x-naelao-tenant-id": tenant, "x-naelao-internal-token": token },
    ...(text ? { body: text } : {}),
  }), env(d1), {} as ExecutionContext);
}

describe("D18.8.2 kind preferences table (migration 0354)", () => {
  it("keeps the 0317 per-Space table intact after the kind table is created", () => {
    const db = migratedDb();
    const cols = (db.prepare("PRAGMA table_info(notification_preferences)").all() as Array<{ name: string }>).map((c) => c.name);
    expect(cols).toContain("space_id");
    expect(cols).not.toContain("owner_id");
    const kindCols = (db.prepare("PRAGMA table_info(notification_kind_preferences)").all() as Array<{ name: string }>).map((c) => c.name);
    expect(kindCols).toEqual(expect.arrayContaining(["tenant_id", "owner_id", "kind", "channels_json", "muted_until", "updated_at"]));
  });

  it("writes and reads kind rows through the route using the kind table, never the 0317 table", async () => {
    const db = migratedDb();
    const { d1, seen } = sqliteD1(db);
    const put = await call(d1, "PUT", "/internal/preferences/user/user-1/run_failed", "tenant-a", { channels: ["email"] });
    expect(put.status).toBe(200);
    const get = await call(d1, "GET", "/internal/preferences/user/user-1", "tenant-a");
    expect(await get.json()).toMatchObject({ preferences: [{ kind: "run_failed", channels: ["email"] }] });
    const kindSql = seen.filter((s) => /kind_preferences|notification_preferences/.test(s));
    expect(kindSql.length).toBeGreaterThan(0);
    for (const sql of kindSql) expect(sql).toContain("notification_kind_preferences");
  });

  it("dispatch gate reads the stored kind channels from the kind table and still reads quiet hours from the 0317 table", async () => {
    const db = migratedDb();
    db.prepare("INSERT INTO notification_kind_preferences (tenant_id, owner_id, kind, channels_json, muted_until, updated_at) VALUES (?,?,?,?,?,?)")
      .run("tenant-a", "user-1", "run_failed", '["in_app"]', null, "2026-12-16T00:00:00.000Z");
    const { d1 } = sqliteD1(db);
    const gate = await checkDispatchGate(d1, { tenantId: "tenant-a", userId: "user-1", spaceId: null, kind: "run_failed", channel: "email", now: new Date("2026-12-16T12:00:00Z") });
    expect(gate.allow).toBe(false);
  });
});
