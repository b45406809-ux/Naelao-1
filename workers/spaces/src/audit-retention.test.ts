// P30.10: old bot actions go by plan; money and erasure entries stay; nothing goes while the switch is off.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createFakeD1 } from "../../../tests/stubs/d1-sqlite.js";
import { pruneAuditLog } from "./audit-retention.js";

const migration = (name: string) => readFileSync(join(__dirname, "../../../infra/migrations", name), "utf8");
const NOW = Date.parse("2027-06-01T00:00:00Z");

function setup() {
  const fake = createFakeD1([`CREATE TABLE spaces (id TEXT, tenant_id TEXT, product_id TEXT); CREATE TABLE space_members (space_id TEXT, end_user_id TEXT, role TEXT);
    CREATE TABLE product_user_subscriptions (product_id TEXT, end_user_id TEXT, plan_tier TEXT, status TEXT); CREATE TABLE orgs (id TEXT, plan_tier TEXT);`,
    migration("0005_audit.sql"), migration("0355_audit_log_writer_columns.sql"), migration("0383_audit_log_append_only.sql")]);
  fake.db.exec(`INSERT INTO spaces VALUES ('free','t1','p'), ('paid','t1','p'); INSERT INTO space_members VALUES ('paid','boss','owner');
    INSERT INTO product_user_subscriptions VALUES ('p','boss','business','active'); INSERT INTO orgs VALUES ('t1','free');`);
  const add = (id: string, type: string, space: string, at: string) => fake.db.prepare(`INSERT INTO audit_log (id,tenant_id,actor_id,actor_type,event_type,resource_type,resource_id,event_data,created_at)
    VALUES (?, 't1', 'u', 'user', ?, 'x', 'x', ?, ?)`).run(id, type, JSON.stringify({ space_id: space }), at);
  add("old", "bot_action", "free", "2027-01-01 10:00:00"); add("recent", "bot_action", "free", "2027-05-01 10:00:00");
  add("money", "billing_payment_success", "free", "2027-01-01 10:00:00"); add("business", "bot_action", "paid", "2027-01-01 10:00:00");
  const left = () => fake.db.prepare("SELECT id FROM audit_log ORDER BY id").all().map((row) => (row as { id: string }).id);
  return { db: fake as unknown as D1Database, fake, left };
}

describe("audit retention", () => {
  it("does nothing while switched off", async () => {
    const { db, left } = setup();
    expect(await pruneAuditLog({ PLATFORM_DB: db }, NOW)).toBe(0);
    expect(left()).toEqual(["business", "money", "old", "recent"]);
  });

  it("removes only bot actions past the plan's period, and closes the gate again", async () => {
    const { db, fake, left } = setup();
    expect(await pruneAuditLog({ PLATFORM_DB: db, AUDIT_RETENTION_ENABLED: "true" }, NOW)).toBe(1);
    expect(left()).toEqual(["business", "money", "recent"]);
    expect(() => fake.db.exec("DELETE FROM audit_log WHERE id = 'recent'")).toThrow("audit_log_is_append_only");
  });
});
