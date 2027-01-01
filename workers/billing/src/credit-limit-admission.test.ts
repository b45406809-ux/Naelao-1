import { describe, expect, it } from "vitest";
import { createDOStorage } from "../../../tests/unit/helpers/sqlite-do-shim";
import { creditLimitsFor, getPlanCreditUse, llmReservationAdmission, overageFor, planQuotaLimits } from "./quota.js";

function setup() {
  const storage = createDOStorage();
  storage.sql.exec(`CREATE TABLE usage_events(org_id TEXT,event_type TEXT,quantity INTEGER,recorded_at TEXT,schema_version INTEGER DEFAULT 2,payer_kind TEXT,charge_micros INTEGER,originator_user_id TEXT);
    CREATE TABLE llm_token_reservations(hold_micros INTEGER,org_id TEXT,run_id TEXT,status TEXT,expires_at TEXT,estimated_tokens INTEGER,max_charge_micros INTEGER,originator_user_id TEXT,created_at TEXT DEFAULT(datetime('now')));
    CREATE TABLE decision_call_reservations(org_id TEXT,status TEXT,created_at TEXT DEFAULT(datetime('now')),max_tokens INTEGER,max_credits INTEGER,originator_user_id TEXT);`);
  const used = (micros: number | null, when = "now", quantity = 10, payer = "plan_quota") =>
    storage.sql.exec("INSERT INTO usage_events(org_id,event_type,quantity,recorded_at,payer_kind,charge_micros) VALUES('org-a','llm_tokens',?,datetime(?),?,?)", quantity, when, payer, micros);
  const admits = (tier: string, requestMicros: number) => {
    const gate = llmReservationAdmission("org-a", 1_000, planQuotaLimits(tier, true), false, true, undefined, requestMicros);
    return storage.sql.exec(`SELECT 1 WHERE ${gate.predicate}`, ...gate.bindings).toArray().length === 1;
  };
  return { storage, used, admits };
}

describe("plan credit limits (money, not tokens)", () => {
  it("admits up to exactly the plan's credits and no further, counting use and holds", () => {
    const { storage, used, admits } = setup();
    used(2_000_000); // 200 of Free's 300 credits
    storage.sql.exec("INSERT INTO llm_token_reservations(org_id,run_id,status,expires_at,estimated_tokens,max_charge_micros) VALUES('org-a','r','held',datetime('now','+10 minutes'),5,500000)");
    expect(admits("free", 500_000)).toBe(true);
    expect(admits("free", 500_001)).toBe(false);
    expect(admits("growth", 500_001)).toBe(true);
  });

  it("ignores token counts: many cheap tokens fit, a few dear ones do not", () => {
    const { used, admits } = setup();
    used(1_000, "now", 500_000_000);
    expect(admits("free", 1_000_000)).toBe(true);
    used(2_999_000, "now", 3);
    expect(admits("free", 1)).toBe(false);
  });

  it("counts only this month's plan usage, and prices an unpriced row by its tokens", async () => {
    const { storage, used } = setup();
    used(900, "now", 10, "plan_quota");
    used(null, "now", 250);
    used(5_000, "-40 days");
    used(7_000, "now", 10, "platform");
    storage.sql.exec("INSERT INTO decision_call_reservations(org_id,status,max_tokens,max_credits) VALUES('org-a','held',100,4)");
    const db = { prepare: (sql: string) => ({ bind: (...values: unknown[]) => ({ first: async () => storage.sql.exec(sql, ...values).toArray()[0] }) }) };
    await expect(getPlanCreditUse(db as never, "org-a")).resolves.toEqual({ usedMicros: 1_150, heldMicros: 400 });
  });

  it("keeps the token windows when credit limits are off", () => {
    expect(planQuotaLimits("free", false).monthlyCreditMicros).toBeUndefined();
    expect([planQuotaLimits("free", true).monthlyCreditMicros, planQuotaLimits("business", true).monthlyCreditMicros]).toEqual([3_000_000, 60_000_000]);
  });

  it("gives a signed-up person the plan they paid for, never the organisation's", async () => {
    const storage = createDOStorage();
    storage.sql.exec(`CREATE TABLE products(id TEXT,tenant_id TEXT);
      CREATE TABLE product_user_subscriptions(product_id TEXT,end_user_id TEXT,plan_tier TEXT,status TEXT,current_period_end TEXT);
      INSERT INTO products VALUES('p','org-a');
      INSERT INTO product_user_subscriptions VALUES('p','paid','growth','active',NULL),('p','ended','growth','cancelled','2020-01-01T00:00:00Z');`);
    const db = { prepare: (sql: string) => ({ bind: (...values: unknown[]) => ({ first: async () => storage.sql.exec(sql, ...values).toArray()[0] ?? null,
      all: async () => ({ results: [] }) }) }) } as never;
    const credits = async (person: string) => (await creditLimitsFor(db, "org-a", "business", true, { person })).monthlyCreditMicros;
    await expect(credits("paid")).resolves.toBe(15_000_000);
    await expect(credits("ended")).resolves.toBe(3_000_000);
    await expect(credits("never")).resolves.toBe(3_000_000);
  });

  it("stops a used-up signed-up person even when their product's organisation may go over", () => {
    const { storage } = setup();
    storage.sql.exec("CREATE TABLE product_end_users(product_space_id TEXT,end_user_id TEXT); CREATE TABLE products(id TEXT,tenant_id TEXT)");
    storage.sql.exec("INSERT INTO usage_events(org_id,event_type,quantity,recorded_at,payer_kind,charge_micros,originator_user_id) VALUES('org-a','llm_tokens',1,datetime('now'),'plan_quota',3000000,'sam')");
    const admits = (person: string, listed: string) => {
      const scope = { person };
      const gate = llmReservationAdmission("org-a", 1, planQuotaLimits("free", true), overageFor(true, scope, true, listed), true, scope, 1);
      return storage.sql.exec(`SELECT 1 WHERE ${gate.predicate}`, ...gate.bindings).toArray().length === 1;
    };
    expect(admits("sam", "")).toBe(false);
    expect(admits("sam", "someone-else, sam")).toBe(true);
    expect(overageFor(true, { others: true }, true)).toBe(true);
    expect(overageFor(true, { person: "sam" }, false)).toBe(true);
  });
});
