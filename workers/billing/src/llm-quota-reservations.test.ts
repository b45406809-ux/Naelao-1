import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createDOStorage } from "../../../tests/unit/helpers/sqlite-do-shim";
import { llmReservationAdmission, quotaScope, type QuotaLimits } from "./quota.js";
import { attributeScheduledRun } from "./index.js";

describe("monthly LLM quota reservations", () => {
  it("admits against actual usage plus live holds across every configured window", () => {
    const storage = createDOStorage();
    storage.sql.exec("CREATE TABLE usage_events(trace_id TEXT,id TEXT PRIMARY KEY,org_id TEXT,space_id TEXT,event_type TEXT,quantity INTEGER,recorded_at TEXT,event_hash TEXT,schema_version INTEGER NOT NULL DEFAULT 1,payer_kind TEXT)");
    storage.sql.exec(readFileSync(join(__dirname, "../../../infra/migrations/0098_llm_token_reservations.sql"), "utf8"));
    storage.sql.exec(readFileSync(join(__dirname, "../../../infra/migrations/0152_decision_call_reservations.sql"), "utf8"));
    const limits: QuotaLimits = { maxSpaces: 0, maxKbDocs: 0, maxApiCallsPerMonth: 0, maxMonthlyTokens: 2_000, maxMonthlyInfraCredits: 0, maxDailyTokens: 100, maxWeeklyTokens: 500 };
    storage.sql.exec("INSERT INTO usage_events(id,org_id,space_id,event_type,quantity,recorded_at,event_hash) VALUES('used','org-a','space-a','llm_tokens',35,datetime('now'),'used-hash')");
    storage.sql.exec("INSERT INTO llm_token_reservations(id,org_id,space_id,run_id,estimated_tokens,status,expires_at) VALUES('held','org-a','space-a','run-held',40,'held',datetime('now','+10 minutes'))");
    const admitted = llmReservationAdmission("org-a", 25, limits, false);
    expect(storage.sql.exec(`SELECT 1 WHERE ${admitted.predicate}`, ...admitted.bindings).toArray()).toHaveLength(1);
    const denied = llmReservationAdmission("org-a", 26, limits, false);
    expect(storage.sql.exec(`SELECT 1 WHERE ${denied.predicate}`, ...denied.bindings).toArray()).toHaveLength(0);
    const overage = llmReservationAdmission("org-a", 1_000, limits, true);
    expect(storage.sql.exec(`SELECT 1 WHERE ${overage.predicate}`, ...overage.bindings).toArray()).toHaveLength(1);
  });

  it("does not count an expired ISO hold from earlier today against quota", () => {
    const storage = createDOStorage();
    storage.sql.exec("CREATE TABLE usage_events(trace_id TEXT,id TEXT PRIMARY KEY,org_id TEXT,space_id TEXT,event_type TEXT,quantity INTEGER,recorded_at TEXT,event_hash TEXT,schema_version INTEGER NOT NULL DEFAULT 1,payer_kind TEXT)");
    storage.sql.exec(readFileSync(join(__dirname, "../../../infra/migrations/0098_llm_token_reservations.sql"), "utf8"));
    storage.sql.exec(readFileSync(join(__dirname, "../../../infra/migrations/0152_decision_call_reservations.sql"), "utf8"));
    storage.sql.exec(
      "INSERT INTO llm_token_reservations(id,org_id,space_id,run_id,estimated_tokens,status,expires_at) VALUES(?,?,?,?,?,'held',?)",
      "expired", "org-a", "space-a", "run-expired", 100, new Date(Date.now() - 60_000).toISOString()
    );
    const limits: QuotaLimits = { maxSpaces: 0, maxKbDocs: 0, maxApiCallsPerMonth: 0, maxMonthlyTokens: 100, maxMonthlyInfraCredits: 0, maxDailyTokens: 100, maxWeeklyTokens: 100 };
    const admission = llmReservationAdmission("org-a", 90, limits, false);
    expect(storage.sql.exec(`SELECT 1 WHERE ${admission.predicate}`, ...admission.bindings).toArray()).toHaveLength(1);
  });

  it("rolls up eligible usage, tracks insert/update/delete, and matches raw window decisions", () => {
    const storage = createDOStorage();
    storage.sql.exec(`CREATE TABLE usage_events(trace_id TEXT,id TEXT PRIMARY KEY,org_id TEXT,event_type TEXT,quantity INTEGER,recorded_at TEXT,
      schema_version INTEGER NOT NULL DEFAULT 1,payer_kind TEXT);
      CREATE TABLE llm_token_reservations(hold_micros INTEGER,id TEXT PRIMARY KEY,org_id TEXT,status TEXT,expires_at TEXT,estimated_tokens INTEGER,created_at TEXT DEFAULT(datetime('now')));
      CREATE TABLE decision_call_reservations(org_id TEXT,status TEXT,created_at TEXT,max_tokens INTEGER);`);
    storage.sql.exec(`INSERT INTO usage_events(id,org_id,event_type,quantity,recorded_at,schema_version,payer_kind) VALUES
      ('today-plan','org-a','llm_tokens',10,datetime('now'),2,'plan_quota'),
      ('today-legacy','org-a','decision_tokens',5,datetime('now'),1,NULL),
      ('today-platform','org-a','llm_tokens',900,datetime('now'),2,'platform'),
      ('week-plan','org-a','llm_tokens',20,datetime('now','-2 days'),2,'plan_quota'),
      ('older-plan','org-a','llm_tokens',30,datetime('now','-8 days'),2,'plan_quota'),
      ('other-org','org-b','llm_tokens',700,datetime('now'),2,'plan_quota');`);
    storage.sql.exec(readFileSync(join(__dirname, "../../../infra/migrations/0345_usage_quota_daily_rollups.sql"), "utf8"));
    expect(storage.sql.exec("SELECT event_type,usage_day,total_quantity FROM usage_quota_daily WHERE org_id='org-a' ORDER BY usage_day,event_type").toArray())
      .toHaveLength(4);
    expect(storage.sql.exec("SELECT total_quantity FROM usage_quota_hourly WHERE org_id='org-a' AND event_type='llm_tokens' AND usage_hour=strftime('%Y-%m-%d %H:00:00',datetime('now'))").toArray())
      .toEqual([{ total_quantity: 10 }]);

    storage.sql.exec("INSERT INTO usage_events(id,org_id,event_type,quantity,recorded_at,schema_version,payer_kind) VALUES('new','org-a','llm_tokens',7,datetime('now'),2,'plan_quota')");
    const today = storage.sql.exec("SELECT date('now') AS usage_day").toArray()[0]?.usage_day;
    expect(storage.sql.exec("SELECT total_quantity FROM usage_quota_daily WHERE org_id='org-a' AND event_type='llm_tokens' AND usage_day=?", today).toArray())
      .toEqual([{ total_quantity: 17 }]);
    expect(storage.sql.exec("SELECT total_quantity FROM usage_quota_hourly WHERE org_id='org-a' AND event_type='llm_tokens' AND usage_hour=strftime('%Y-%m-%d %H:00:00',datetime('now'))").toArray())
      .toEqual([{ total_quantity: 17 }]);
    storage.sql.exec("UPDATE usage_events SET quantity=9,payer_kind='platform' WHERE id='new'");
    expect(storage.sql.exec("SELECT total_quantity FROM usage_quota_daily WHERE org_id='org-a' AND event_type='llm_tokens' AND usage_day=?", today).toArray())
      .toEqual([{ total_quantity: 10 }]);
    storage.sql.exec("UPDATE usage_events SET payer_kind='plan_quota' WHERE id='new'");
    storage.sql.exec("DELETE FROM usage_events WHERE id='new'");
    expect(storage.sql.exec("SELECT total_quantity FROM usage_quota_daily WHERE org_id='org-a' AND event_type='llm_tokens' AND usage_day=?", today).toArray())
      .toEqual([{ total_quantity: 10 }]);

    const limits: QuotaLimits = { maxSpaces: 0, maxKbDocs: 0, maxApiCallsPerMonth: 0, maxMonthlyTokens: 100,
      maxMonthlyInfraCredits: 0, maxDailyTokens: 20, maxWeeklyTokens: 40 };
    for (const estimate of [5, 6, 15, 16, 40]) {
      const raw = llmReservationAdmission("org-a", estimate, limits, false);
      const rollup = llmReservationAdmission("org-a", estimate, limits, false, true);
      expect(storage.sql.exec(`SELECT 1 WHERE ${rollup.predicate}`, ...rollup.bindings).toArray().length)
        .toBe(storage.sql.exec(`SELECT 1 WHERE ${raw.predicate}`, ...raw.bindings).toArray().length);
    }
  });

  it("preserves the rolling week boundary across ISO and SQLite timestamps", () => {
    const storage = createDOStorage();
    storage.sql.exec(`CREATE TABLE usage_events(trace_id TEXT,id TEXT PRIMARY KEY,org_id TEXT,event_type TEXT,quantity INTEGER,recorded_at TEXT,
      schema_version INTEGER NOT NULL DEFAULT 1,payer_kind TEXT);
      CREATE TABLE llm_token_reservations(hold_micros INTEGER,id TEXT PRIMARY KEY,org_id TEXT,status TEXT,expires_at TEXT,estimated_tokens INTEGER,created_at TEXT DEFAULT(datetime('now')));
      CREATE TABLE decision_call_reservations(org_id TEXT,status TEXT,created_at TEXT,max_tokens INTEGER);`);
    storage.sql.exec(`INSERT INTO usage_events(id,org_id,event_type,quantity,recorded_at,schema_version,payer_kind) VALUES
      ('before-sql','org-a','llm_tokens',100,datetime('now','-7 days','-1 second'),2,'plan_quota'),
      ('edge-sql','org-a','llm_tokens',10,datetime('now','-7 days'),2,'plan_quota'),
      ('after-sql','org-a','llm_tokens',20,datetime('now','-7 days','+1 second'),2,'plan_quota'),
      ('edge-iso','org-a','decision_tokens',30,strftime('%Y-%m-%dT%H:%M:%fZ',datetime('now','-7 days')),2,'plan_quota'),
      ('after-iso','org-a','decision_tokens',40,strftime('%Y-%m-%dT%H:%M:%fZ',datetime('now','-7 days','+1 second')),2,'plan_quota');`);
    storage.sql.exec(readFileSync(join(__dirname, "../../../infra/migrations/0345_usage_quota_daily_rollups.sql"), "utf8"));
    const limits: QuotaLimits = { maxSpaces: 0, maxKbDocs: 0, maxApiCallsPerMonth: 0, maxMonthlyTokens: 10_000,
      maxMonthlyInfraCredits: 0, maxDailyTokens: 10_000, maxWeeklyTokens: 1_000 };
    for (const estimate of [1, 9, 10, 11, 59, 60, 61, 100]) {
      const raw = llmReservationAdmission("org-a", estimate, limits, false);
      const rollup = llmReservationAdmission("org-a", estimate, limits, false, true);
      expect(storage.sql.exec(`SELECT 1 WHERE ${rollup.predicate}`, ...rollup.bindings).toArray().length)
        .toBe(storage.sql.exec(`SELECT 1 WHERE ${raw.predicate}`, ...raw.bindings).toArray().length);
    }
  });
});

describe("each product user has their own allowance", () => {
  it("counts a person's own use, leaves product users out of the organisation's, and keeps a product ceiling", async () => {
    const storage = createDOStorage();
    storage.sql.exec(`CREATE TABLE usage_events(trace_id TEXT,id TEXT PRIMARY KEY,org_id TEXT,event_type TEXT,quantity INTEGER,recorded_at TEXT,schema_version INTEGER NOT NULL DEFAULT 1,payer_kind TEXT,originator_user_id TEXT);
      CREATE TABLE llm_token_reservations(hold_micros INTEGER,org_id TEXT,status TEXT,expires_at TEXT,estimated_tokens INTEGER,created_at TEXT,originator_user_id TEXT,run_id TEXT);
      CREATE TABLE decision_call_reservations(org_id TEXT,status TEXT,created_at TEXT,max_tokens INTEGER,originator_user_id TEXT);
      CREATE TABLE products(id TEXT,tenant_id TEXT); CREATE TABLE product_end_users(product_space_id TEXT,end_user_id TEXT);
      INSERT INTO products VALUES('p1','org-a'); INSERT INTO product_end_users VALUES('p1','heavy'),('p1','light');
      INSERT INTO usage_events(id,org_id,event_type,quantity,recorded_at,originator_user_id) VALUES('h','org-a','llm_tokens',100,datetime('now'),'heavy'),('b','org-a','llm_tokens',10,datetime('now'),NULL);`);
    const db = { prepare: (sql: string) => ({ bind: (...values: unknown[]) => ({ first: async () => storage.sql.exec(sql, ...values).toArray()[0] }) }) } as unknown as D1Database;
    const limits: QuotaLimits = { maxSpaces: 0, maxKbDocs: 0, maxApiCallsPerMonth: 0, maxMonthlyTokens: 100, maxMonthlyInfraCredits: 0 };
    const fits = async (who: string | undefined, tokens: number) => {
      const gate = llmReservationAdmission("org-a", tokens, limits, false, true, await quotaScope(db, "org-a", who));
      return storage.sql.exec(`SELECT 1 WHERE ${gate.predicate}`, ...gate.bindings).toArray().length === 1;
    };
    expect(await fits("heavy", 1)).toBe(false);
    expect(await fits("light", 100)).toBe(true);
    expect(await fits("light", 101)).toBe(false);
    expect(await fits(undefined, 90)).toBe(true);
    expect(await fits(undefined, 91)).toBe(false);
    storage.sql.exec("INSERT INTO usage_events(id,org_id,event_type,quantity,recorded_at,originator_user_id) VALUES('x','org-a','llm_tokens',9885,datetime('now'),'heavy')");
    expect(await fits("light", 10)).toBe(false);
    expect(await quotaScope(db, "org-b", "light")).toBeUndefined();
  });
});

describe("a clock-fired scheduled run counts against the schedule's owner", () => {
  it("names the owner only when nobody else is named", async () => {
    const storage = createDOStorage();
    storage.sql.exec("CREATE TABLE scheduled_jobs(id TEXT,tenant_id TEXT,owner_user_id TEXT,created_by_user_id TEXT); INSERT INTO scheduled_jobs VALUES('44167c3c-7871-485a-9dea-5d8bd7909926','org-a','owner','maker')");
    const db = { prepare: (sql: string) => ({ bind: (...values: unknown[]) => ({ first: async () => storage.sql.exec(sql, ...values).toArray()[0] ?? null }) }) } as unknown as D1Database;
    const run_id = "scheduled-job:44167c3c-7871-485a-9dea-5d8bd7909926:499493";
    const named = async (body: { run_id: string; originator_user_id?: string }, org = "org-a") => { await attributeScheduledRun(db, org, body); return body.originator_user_id; };
    expect(await named({ run_id })).toBe("owner");
    expect(await named({ run_id, originator_user_id: "asker" })).toBe("asker");
    expect(await named({ run_id }, "org-b")).toBeUndefined();
    expect(await named({ run_id: "chat-run" })).toBeUndefined();
  });
});
