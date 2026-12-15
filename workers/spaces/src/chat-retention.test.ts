import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { mintInternalToken } from "@naelao/http";
import { createDOStorage } from "../../../tests/unit/helpers/sqlite-do-shim";
import type { Env } from "./index.js";
import { parseChatRetentionDays, registerChatRetentionRoutes, sweepChatRetention } from "./chat-retention.js";
import { sweepExpiredChatMessages } from "./do/chat-retention-sweep.js";
import { PLATFORM_SCHEMA, sqliteD1 } from "./sqlite-d1-test-helpers.js";

const secret = "chat-retention-test-secret";
const migration = readFileSync(join(__dirname, "../../../infra/migrations/0316_space_chat_retention.sql"), "utf8");

describe("parseChatRetentionDays", () => {
  it("accepts 30, 90, 365 and null (forever) only", () => {
    expect(parseChatRetentionDays(30)).toBe(30);
    expect(parseChatRetentionDays(90)).toBe(90);
    expect(parseChatRetentionDays(365)).toBe(365);
    expect(parseChatRetentionDays(null)).toBeNull();
    for (const bad of [0, 7, 180, "30", undefined, 30.5, -1]) expect(parseChatRetentionDays(bad)).toBeUndefined();
  });
});

function harness() {
  const { db, platform } = sqliteD1(PLATFORM_SCHEMA + migration);
  db.exec("INSERT INTO spaces (id,tenant_id,status) VALUES ('s1','t1','active')");
  db.exec("INSERT INTO space_members (id,space_id,tenant_id,end_user_id,role) VALUES ('m1','s1','t1','own','owner'),('m2','s1','t1','mem','member')");
  const app = new Hono<{ Bindings: Env }>();
  registerChatRetentionRoutes(app);
  const env = { PLATFORM_DB: platform, PLATFORM_SECRET: secret } as unknown as Env;
  const call = async (user: string, method: "GET" | "PUT", body?: unknown) => app.request("/spaces/s1/chat-retention", {
    method,
    headers: { "content-type": "application/json", "x-naelao-tenant-id": "t1", "x-naelao-user-id": user,
      "x-naelao-role": "product_end_user", "x-naelao-internal-token": await mintInternalToken(secret, "t1") },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }, env);
  return { db, platform, call };
}

describe("chat retention routes", () => {
  it("defaults to forever and lets an owner set and clear a window", async () => {
    const h = harness();
    expect(await (await h.call("own", "GET")).json()).toMatchObject({ retention_days: null });
    expect((await h.call("own", "PUT", { retention_days: 90 })).status).toBe(200);
    expect(await (await h.call("own", "GET")).json()).toMatchObject({ retention_days: 90 });
    expect((await h.call("own", "PUT", { retention_days: null })).status).toBe(200);
    expect(await (await h.call("own", "GET")).json()).toMatchObject({ retention_days: null });
    expect(h.db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE event_type='space_chat_retention_changed'").get()).toEqual({ n: 2 });
  });

  it("rejects invalid windows and non-managers", async () => {
    const h = harness();
    expect((await h.call("own", "PUT", { retention_days: 180 })).status).toBe(400);
    expect((await h.call("own", "PUT", {})).status).toBe(400);
    expect((await h.call("mem", "PUT", { retention_days: 30 })).status).toBe(403);
    expect((await h.call("mem", "GET")).status).toBe(403);
  });
});

describe("sweepChatRetention", () => {
  it("only sweeps Spaces with a window and marks finished ones swept", async () => {
    const h = harness();
    h.db.exec("INSERT INTO spaces (id,tenant_id,status) VALUES ('s2','t1','active'),('s3','t1','deleted')");
    h.db.exec(`INSERT INTO space_chat_retention (space_id,tenant_id,retention_days,updated_by,updated_at) VALUES
      ('s1','t1',30,'own','2026-01-01'),('s2','t1',NULL,'own','2026-01-01'),('s3','t1',30,'own','2026-01-01')`);
    const bodies: unknown[] = [];
    const fetch = vi.fn(async (request: Request) => { bodies.push(await request.json()); return Response.json({ deleted: 3, more: false }); });
    const env = { PLATFORM_DB: h.platform, PLATFORM_SECRET: secret,
      SPACE_DO: { idFromName: (name: string) => name, get: () => ({ fetch }) } } as unknown as Env;
    const result = await sweepChatRetention(env, new Date("2026-06-01T00:00:00Z"));
    expect(result).toEqual({ spaces: 1, deleted: 3, failed: 0 });
    expect(bodies).toEqual([{ tenant_id: "t1", space_id: "s1", retention_days: 30, limit: 500 }]);
    expect(h.db.prepare("SELECT last_swept_at FROM space_chat_retention WHERE space_id='s1'").get()).toEqual({ last_swept_at: "2026-06-01T00:00:00.000Z" });
    // Not due again within a day.
    expect(await sweepChatRetention(env, new Date("2026-06-01T05:00:00Z"))).toEqual({ spaces: 0, deleted: 0, failed: 0 });
  });

  it("keeps a Space due while its SpaceDO reports more to delete", async () => {
    const h = harness();
    h.db.exec("INSERT INTO space_chat_retention (space_id,tenant_id,retention_days,updated_by,updated_at) VALUES ('s1','t1',90,'own','2026-01-01')");
    const env = { PLATFORM_DB: h.platform, PLATFORM_SECRET: secret,
      SPACE_DO: { idFromName: (name: string) => name, get: () => ({ fetch: async () => Response.json({ deleted: 500, more: true }) }) } } as unknown as Env;
    await sweepChatRetention(env, new Date("2026-06-01T00:00:00Z"));
    expect(h.db.prepare("SELECT last_swept_at, sweep_attempted_at FROM space_chat_retention").get())
      .toEqual({ last_swept_at: null, sweep_attempted_at: "2026-06-01T00:00:00.000Z" });
  });
});

describe("sweepExpiredChatMessages (SpaceDO)", () => {
  function storage() {
    const s = createDOStorage();
    s.sql.exec(`CREATE TABLE sessions (id TEXT PRIMARY KEY, space_id TEXT, tenant_id TEXT, retention_hold INTEGER NOT NULL DEFAULT 0)`);
    s.sql.exec(`CREATE TABLE messages (id TEXT PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, created_at TEXT)`);
    s.sql.exec(`CREATE TABLE space_retention_events (id TEXT PRIMARY KEY, tenant_id TEXT, space_id TEXT, action TEXT, actor_id TEXT, details_json TEXT, created_at TEXT)`);
    s.sql.exec(`CREATE TABLE space_retention_policies (space_id TEXT PRIMARY KEY, archive_before_delete INTEGER NOT NULL DEFAULT 0)`);
    s.sql.exec(`CREATE TABLE space_erasure_tombstones (tenant_id TEXT, space_id TEXT)`);
    s.sql.exec("INSERT INTO sessions VALUES ('a','s1','t1',0),('held','s1','t1',1),('other','s2','t1',0)");
    s.sql.exec(`INSERT INTO messages VALUES
      ('old1','a','user','x','2026-01-01 00:00:00'),('old2','a','assistant','y','2026-01-02T00:00:00.000Z'),
      ('new','a','user','z','2026-05-20 00:00:00'),('heldold','held','user','h','2026-01-01 00:00:00'),
      ('otherold','other','user','o','2026-01-01 00:00:00')`);
    return s;
  }
  const ids = (s: ReturnType<typeof storage>) => s.sql.exec<{ id: string }>("SELECT id FROM messages ORDER BY id").toArray().map((r) => r.id);
  const now = new Date("2026-06-01T00:00:00Z");

  it("deletes only this Space's unheld messages older than the window, in bounded batches", () => {
    const s = storage();
    expect(sweepExpiredChatMessages(s as never, { tenantId: "t1", spaceId: "s1", retentionDays: 30, limit: 1, now }))
      .toMatchObject({ status: "swept", deleted: 1, more: true });
    expect(sweepExpiredChatMessages(s as never, { tenantId: "t1", spaceId: "s1", retentionDays: 30, limit: 1, now }))
      .toMatchObject({ status: "swept", deleted: 1, more: false });
    expect(ids(s)).toEqual(["heldold", "new", "otherold"]);
    expect(s.sql.exec("SELECT action FROM space_retention_events").toArray()).toEqual([{ action: "chat_retention_auto_deleted" }, { action: "chat_retention_auto_deleted" }]);
  });

  it("deletes nothing when the data-ops policy requires an archive first, or the Space is erased", () => {
    const s = storage();
    s.sql.exec("INSERT INTO space_retention_policies VALUES ('s1',1)");
    expect(sweepExpiredChatMessages(s as never, { tenantId: "t1", spaceId: "s1", retentionDays: 30, limit: 10, now }))
      .toEqual({ status: "skipped", reason: "archive_before_delete", deleted: 0, more: false });
    s.sql.exec("INSERT INTO space_erasure_tombstones VALUES ('t1','s2')");
    expect(sweepExpiredChatMessages(s as never, { tenantId: "t1", spaceId: "s2", retentionDays: 30, limit: 10, now }))
      .toMatchObject({ status: "skipped", reason: "space_erased" });
    expect(ids(s)).toHaveLength(5);
  });
});
