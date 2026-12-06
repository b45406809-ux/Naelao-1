import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Hono } from "hono";
import { createFakeD1 } from "../../../../tests/stubs/d1-sqlite.js";
import { registerBotAppGrantRoutes, type BotAppGrantRoutesEnv } from "./bot-app-grants.js";

const SCHEMA = `
CREATE TABLE spaces (id TEXT PRIMARY KEY, tenant_id TEXT, status TEXT, product_id TEXT);
CREATE TABLE space_members (space_id TEXT, end_user_id TEXT, role TEXT, suspended_at TEXT);
CREATE TABLE product_end_users (product_space_id TEXT, end_user_id TEXT, erasure_started_at TEXT, deleted_at TEXT);
CREATE TABLE mcp_servers (id TEXT, tenant_id TEXT, space_id TEXT, name TEXT, connector_provider TEXT, enabled INTEGER);
`;

function fixture() {
  const migration = readFileSync(join(__dirname, "../../../../infra/migrations/0318_bot_app_grants.sql"), "utf8");
  const db = createFakeD1([SCHEMA, migration]);
  db.db.exec(`
    INSERT INTO spaces VALUES ('space-a','tenant-a','active',NULL), ('space-b','tenant-b','active',NULL);
    INSERT INTO space_members VALUES ('space-a','owner-1','owner',NULL), ('space-a','admin-1','admin',NULL),
      ('space-a','member-1','member',NULL), ('space-a','member-2','member',NULL), ('space-a','viewer-1','viewer',NULL);
    INSERT INTO mcp_servers VALUES ('srv-1','tenant-a','space-a','notion','composio',1), ('srv-2','tenant-a','space-a','gmail','composio',1),
      ('srv-3','tenant-b','space-b','notion','composio',1);
  `);
  const app = new Hono<{ Bindings: BotAppGrantRoutesEnv }>();
  registerBotAppGrantRoutes(app);
  const env = { PLATFORM_DB: db as unknown as D1Database, PLATFORM_SECRET: "secret" };
  const call = (method: string, user: string, body?: unknown, space = "space-a", tenant = "tenant-a") =>
    app.fetch(new Request(`http://spaces/spaces/${space}/connectors/app-grants`, {
      method,
      headers: { "content-type": "application/json", "x-naelao-tenant-id": tenant, "x-naelao-user-id": user, "x-naelao-role": "product_end_user" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }), env);
  return { db, call };
}

describe("bot app grants routes", () => {
  it("returns the Space's connections with no grants by default (today's behaviour)", async () => {
    const { call } = fixture();
    const res = await call("GET", "member-1");
    expect(res.status).toBe(200);
    const body = await res.json() as { apps: Array<{ key: string }>; grants: unknown[]; can_edit_business: boolean; can_edit_personal: boolean; default_level: string };
    expect(body.apps.map((a) => a.key)).toEqual(["gmail", "notion"]);
    expect(body.grants).toEqual([]);
    expect(body.default_level).toBe("read_write");
    expect(body.can_edit_business).toBe(false);
    expect(body.can_edit_personal).toBe(true);
  });

  it("lets an admin change a business cell, audits it, and read_write returns to no row", async () => {
    const { call, db } = fixture();
    const put = await call("PUT", "admin-1", { app_key: "notion", project_id: "bot-a", level: "read" });
    expect(put.status).toBe(200);
    const seen = await (await call("GET", "member-1")).json() as { grants: Array<Record<string, unknown>> };
    expect(seen.grants).toEqual([expect.objectContaining({ app_key: "notion", project_id: "bot-a", level: "read", personal: false })]);
    await call("PUT", "owner-1", { app_key: "notion", project_id: "bot-a", level: "read_write" });
    expect(db.db.prepare("SELECT COUNT(*) AS n FROM bot_app_grants").get()).toEqual({ n: 0 });
    expect(db.db.prepare("SELECT previous_level, level, actor_id FROM bot_app_grant_audit ORDER BY created_at, rowid").all()).toEqual([
      { previous_level: null, level: "read", actor_id: "admin-1" },
      { previous_level: "read", level: "read_write", actor_id: "owner-1" },
    ]);
  });

  it("refuses business changes from members and viewers", async () => {
    const { call, db } = fixture();
    expect((await call("PUT", "member-1", { app_key: "notion", project_id: "bot-a", level: "no_access" })).status).toBe(403);
    expect((await call("PUT", "viewer-1", { app_key: "notion", project_id: "bot-a", level: "no_access", personal: true })).status).toBe(403);
    expect((await call("PUT", "outsider", { app_key: "notion", project_id: "bot-a", level: "no_access" })).status).toBe(403);
    expect(db.db.prepare("SELECT COUNT(*) AS n FROM bot_app_grants").get()).toEqual({ n: 0 });
  });

  it("keeps personal grants to their owner: others neither see nor overwrite them", async () => {
    const { call, db } = fixture();
    expect((await call("PUT", "member-1", { app_key: "gmail", project_id: "bot-a", level: "asks_first", personal: true })).status).toBe(200);
    const own = await (await call("GET", "member-1")).json() as { grants: unknown[] };
    const other = await (await call("GET", "member-2")).json() as { grants: unknown[] };
    const admin = await (await call("GET", "admin-1")).json() as { grants: unknown[] };
    expect(own.grants).toHaveLength(1);
    expect(other.grants).toEqual([]);
    expect(admin.grants).toEqual([]);
    await call("PUT", "admin-1", { app_key: "gmail", project_id: "bot-a", level: "read_write", personal: true });
    expect(db.db.prepare("SELECT owner_user_id, level FROM bot_app_grants").all()).toEqual([{ owner_user_id: "member-1", level: "asks_first" }]);
  });

  it("validates input and refuses apps that are not connected in this Space or tenant", async () => {
    const { call } = fixture();
    expect((await call("PUT", "admin-1", { app_key: "notion", project_id: "bot-a", level: "everything" })).status).toBe(400);
    expect((await call("PUT", "admin-1", { app_key: "", project_id: "bot-a", level: "read" })).status).toBe(400);
    expect((await call("PUT", "admin-1", { app_key: "slack", project_id: "bot-a", level: "read" })).status).toBe(404);
    expect((await call("GET", "admin-1", undefined, "space-b", "tenant-a")).status).toBe(403);
  });
});
