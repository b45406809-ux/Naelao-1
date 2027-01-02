// 11.G9: one model per bot, set by its owner or a Space admin, from the plan's catalog.
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { planModelCatalog } from "@naelao/billing-core";
import { handleBotModel } from "./bot-model.js";

function setup() {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE orgs (id TEXT, plan_tier TEXT); INSERT INTO orgs VALUES ('t1', 'free');
    CREATE TABLE spaces (id TEXT, tenant_id TEXT, created_by TEXT);
    CREATE TABLE products(id TEXT PRIMARY KEY,tenant_id TEXT); CREATE TABLE product_end_users(product_space_id TEXT,end_user_id TEXT,email TEXT,email_verified_at TEXT,suspended_at TEXT,deleted_at TEXT,PRIMARY KEY(product_space_id,end_user_id)); CREATE TABLE product_user_subscriptions(product_id TEXT,end_user_id TEXT,plan_tier TEXT,status TEXT,current_period_end TEXT);`);
  db.exec(readFileSync(new URL("../../../infra/migrations/0373_bot_models.sql", import.meta.url), "utf8"));
  const statement = (sql: string, values: Array<string | null> = []) => ({
    bind: (...next: Array<string | null>) => statement(sql, next),
    first: async () => db.prepare(sql).get(...values) ?? null,
    run: async () => { db.prepare(sql).run(...values); return {}; },
  });
  const platform = { prepare: (sql: string) => statement(sql) } as unknown as D1Database;
  return (method: string, over: { userId?: string; role?: string | null; body?: unknown; bot?: number } = {}) => handleBotModel({
    method, db: platform, tenantId: "t1", spaceId: "s1", projectId: "b1", userId: over.userId ?? "owner", isProductUser: true, body: over.body,
    loadBot: async () => over.bot ? { ok: false as const, status: over.bot } : { ok: true as const, ownerUserId: "owner" },
    spaceRole: async () => over.role === undefined ? "member" : over.role,
  });
}
const [first, second] = planModelCatalog("free").map((one) => one.model);

describe("bot model", () => {
  it("is kept for the bot when its owner or a Space admin sets it, and cleared with null", async () => {
    const call = setup();
    expect((await call("GET")).body).toEqual({ model: null });
    expect((await call("PUT", { body: { model: first } })).status).toBe(200);
    expect((await call("GET", { userId: "someone" })).body).toEqual({ model: first });
    expect((await call("PUT", { userId: "boss", role: "admin", body: { model: second } })).status).toBe(200);
    expect((await call("GET")).body).toEqual({ model: second });
    expect((await call("PUT", { body: { model: null } })).status).toBe(200);
    expect((await call("GET")).body).toEqual({ model: null });
  });
  it("refuses other members, people who left, and callers who cannot see the bot", async () => {
    const call = setup();
    expect((await call("PUT", { userId: "someone", body: { model: first } })).status).toBe(403);
    expect((await call("PUT", { role: null, body: { model: first } })).status).toBe(403);
    expect((await call("GET", { bot: 404 })).status).toBe(404);
    expect((await call("PUT", { bot: 403, body: { model: first } })).status).toBe(403);
    expect((await call("GET")).body).toEqual({ model: null });
  });
  it("takes only models in the plan's catalog", async () => {
    const call = setup();
    const refused = await call("PUT", { body: { model: "openrouter/vendor/no-such-model" } });
    expect([refused.status, refused.body.error_code]).toEqual([403, "model_not_in_plan"]);
    expect((await call("PUT", { body: {} })).status).toBe(400);
  });
});
