// 11.G9: every run of a bot reads its stored model.
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { planModelCatalog } from "@naelao/billing-core";
import { explicitRunModel, readBotModel, freePlanSavedModel } from "./bot-model.js";

function setup() {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE orgs (id TEXT, plan_tier TEXT); INSERT INTO orgs VALUES ('t1', 'free');
    CREATE TABLE spaces (id TEXT, tenant_id TEXT, created_by TEXT);
    CREATE TABLE products(id TEXT PRIMARY KEY,tenant_id TEXT); CREATE TABLE product_end_users(product_space_id TEXT,end_user_id TEXT,email TEXT,email_verified_at TEXT,suspended_at TEXT,deleted_at TEXT,PRIMARY KEY(product_space_id,end_user_id)); CREATE TABLE product_user_subscriptions(product_id TEXT,end_user_id TEXT,plan_tier TEXT,status TEXT,current_period_end TEXT);`);
  db.exec(readFileSync(new URL("../../../infra/migrations/0373_bot_models.sql", import.meta.url), "utf8"));
  const statement = (sql: string, values: string[] = []) => ({ bind: (...next: string[]) => statement(sql, next), first: async () => db.prepare(sql).get(...values) ?? null });
  const set = (model: string) => db.prepare("INSERT OR REPLACE INTO bot_models (tenant_id, space_id, project_id, model, set_by) VALUES ('t1','s1','b1',?, 'u')").run(model);
  return { db: { prepare: (sql: string) => statement(sql) } as unknown as D1Database, set };
}

describe("bot model at run time", () => {
  it("reads the bot's model, scoped to its tenant and Space", async () => {
    const { db, set } = setup();
    expect(await readBotModel(db, "t1", "s1", "b1")).toBeUndefined();
    const model = planModelCatalog("free")[0]!.model;
    set(model);
    expect(await readBotModel(db, "t1", "s1", "b1")).toBe(model);
    expect(await readBotModel(db, "t2", "s1", "b1")).toBeUndefined();
    expect(await readBotModel(db, "t1", "s1", undefined)).toBeUndefined();
  });
  it("drops a model the plan no longer has, and survives a failing read", async () => {
    const { db, set } = setup();
    set("openrouter/vendor/no-such-model");
    expect(await readBotModel(db, "t1", "s1", "b1")).toBeUndefined();
    const broken = { prepare: () => { throw new Error("no such table"); } } as unknown as D1Database;
    expect(await readBotModel(broken, "t1", "s1", "b1")).toBeUndefined();
  });
  it("does not let a member's one-off choice replace the bot's model", () => {
    expect(explicitRunModel({ requested: "a", botModel: "b", productUser: true, guest: false })).toBeUndefined();
    expect(explicitRunModel({ requested: "a", botModel: undefined, productUser: true, guest: false })).toBe("a");
    expect(explicitRunModel({ requested: "a", botModel: "b", productUser: false, guest: false })).toBe("a");
    expect(explicitRunModel({ requested: "a", botModel: "b", productUser: true, guest: true })).toBe("a");
  });
});

describe("a saved model after moving down to Free", () => {
  const fallback = "openrouter/z-ai/glm-5.3-flash", outside = "openrouter/anthropic/claude-sonnet-5.5";
  it("runs on the default, and only on Free", () => {
    expect(freePlanSavedModel(outside, "free", fallback)).toBe(fallback);
    expect(freePlanSavedModel(outside, null, fallback)).toBe(fallback);
    expect(freePlanSavedModel(outside, "growth", fallback)).toBe(outside);
    expect(freePlanSavedModel(outside, undefined, fallback)).toBe(outside);
    expect(freePlanSavedModel("openrouter/meta/muse-ember-1.1", "free", fallback)).toBe("openrouter/meta/muse-ember-1.1");
    expect(freePlanSavedModel("custom/mine", "free", fallback)).toBe("custom/mine");
  });
});
