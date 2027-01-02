import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { partnerCapAdmission, partnerCapRefusal } from "./partner-cap.js";

function setup() {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE usage_events (org_id TEXT, space_id TEXT, recorded_at TEXT DEFAULT (datetime('now')), charge_micros INTEGER, cost_credits REAL);
    CREATE TABLE llm_token_reservations (org_id TEXT, space_id TEXT, max_charge_micros INTEGER, estimated_tokens INTEGER, status TEXT, expires_at TEXT, hold_micros INTEGER);
    CREATE TABLE decision_call_reservations (org_id TEXT, space_id TEXT, max_credits INTEGER, status TEXT, created_at TEXT DEFAULT (datetime('now')));`);
  db.exec(readFileSync(new URL("../../../infra/migrations/0389_partner_releases.sql", import.meta.url), "utf8"));
  db.exec(`INSERT INTO partner_accounts (space_id,tenant_id,name,country,field,offering,experience,status,applied_by) VALUES ('agency','a','A','US','agency','x','y','approved','o');
    INSERT INTO partner_clients (id,partner_space_id,partner_tenant_id,label,code_sha256,status,client_space_id,client_tenant_id,created_by,created_at,cap_credits)
    VALUES ('l','agency','a','Bakery','h','linked','bakery','b','o',1,100)`);
  const allowed = (micros: number, space = "bakery", enabled = true) => {
    const cap = partnerCapAdmission(enabled, "b", space, micros);
    return (db.prepare(`SELECT COUNT(*) AS n FROM (SELECT 1) WHERE ${cap.predicate}`).get(...cap.bindings) as { n: number }).n === 1;
  };
  const platform = { prepare: (sql: string) => { let values: never[] = []; const s = { bind: (...v: never[]) => { values = v; return s; }, first: async () => db.prepare(sql).get(...values) ?? null }; return s; } } as unknown as D1Database;
  return { db, allowed, platform };
}

describe("a partner's limit on a client (Part 33)", () => {
  it("counts spend and held calls, and stops the call that would go over", async () => {
    const t = setup(); // the limit is 100 credits = 1,000,000 micros
    t.db.exec("INSERT INTO usage_events (org_id,space_id,charge_micros) VALUES ('b','bakery',600000)");
    t.db.exec("INSERT INTO llm_token_reservations (org_id,space_id,max_charge_micros,estimated_tokens,status,expires_at) VALUES ('b','bakery',200000,1,'held',datetime('now','+1 hour'))");
    t.db.exec("INSERT INTO decision_call_reservations (org_id,space_id,max_credits,status) VALUES ('b','bakery',1000,'held')");
    expect(t.allowed(100_000)).toBe(true);
    expect(t.allowed(100_001)).toBe(false);
    expect(await partnerCapRefusal(t.platform, true, "b", "bakery", 100_001)).toMatchObject({ error_code: "quota_exceeded", limit: 100, used: 90 });
    expect(await partnerCapRefusal(t.platform, true, "b", "bakery", 100_000)).toBeNull();
  });

  it("leaves other Spaces, ended links, suspended partners and a switched-off program alone", () => {
    const t = setup();
    expect(t.allowed(2_000_000)).toBe(false);
    expect(t.allowed(2_000_000, "clinic")).toBe(true);
    expect(t.allowed(2_000_000, "bakery", false)).toBe(true);
    t.db.exec("UPDATE partner_accounts SET status='suspended'");
    expect(t.allowed(2_000_000)).toBe(true);
    t.db.exec("UPDATE partner_accounts SET status='approved'; UPDATE partner_clients SET status='ended'");
    expect(t.allowed(2_000_000)).toBe(true);
  });
});
