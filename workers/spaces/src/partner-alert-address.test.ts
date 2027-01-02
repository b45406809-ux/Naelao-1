import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { partnerAlertAddress } from "./partner-clients.js";

const db = new DatabaseSync(":memory:");
db.exec("CREATE TABLE spaces (id TEXT, tenant_id TEXT, product_id TEXT); CREATE TABLE product_end_users (product_space_id TEXT, end_user_id TEXT, email TEXT, email_verified_at TEXT, deleted_at TEXT, suspended_at TEXT)");
db.exec(readFileSync(new URL("../../../infra/migrations/0389_partner_releases.sql", import.meta.url), "utf8"));
db.exec("INSERT INTO spaces VALUES ('agency','t1','product'); INSERT INTO product_end_users VALUES ('product','u1','owner@example.test','2027-01-01',NULL,NULL)");
db.exec("INSERT INTO partner_accounts (space_id,tenant_id,name,country,field,offering,experience,status,applied_by) VALUES ('agency','t1','A','US','agency','x','y','approved','u1')");
const d1 = { prepare: (sql: string) => ({ bind: (...v: never[]) => ({ first: async () => db.prepare(sql).get(...v) ?? null }) }) } as unknown as D1Database;

describe("partner alert email address", () => {
  it("is the applicant's proven address while they run the Space, and nothing otherwise", async () => {
    expect(await partnerAlertAddress(d1, "t1", "agency", async () => "owner")).toBe("owner@example.test");
    expect(await partnerAlertAddress(d1, "t1", "agency", async () => "member")).toBeNull();
    expect(await partnerAlertAddress(d1, "t2", "agency", async () => "owner")).toBeNull();
    db.exec("UPDATE product_end_users SET email_verified_at=NULL");
    expect(await partnerAlertAddress(d1, "t1", "agency", async () => "owner")).toBeNull();
  });
});
