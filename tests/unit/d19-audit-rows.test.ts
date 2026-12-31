// D19.8.8 (T0-13): sensitive routes leave an audit_log row, and an audit outage does not break the route.
import { describe, expect, it } from "vitest";
import admin from "../../workers/admin/src/index.js";
import { recordAudit } from "../../packages/security/src/audit.js";
import { createFakeD1 } from "../stubs/d1-sqlite.js";

const AUDIT_LOG = `CREATE TABLE audit_log (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, event_type TEXT NOT NULL, actor_id TEXT NOT NULL,
  actor_role TEXT, resource_type TEXT NOT NULL, resource_id TEXT NOT NULL, action TEXT NOT NULL, metadata_json TEXT NOT NULL,
  event_data TEXT NOT NULL, ip TEXT, user_agent TEXT, created_at TEXT NOT NULL)`;
const PRODUCTS = `CREATE TABLE products (id TEXT PRIMARY KEY, tenant_id TEXT, status TEXT, suspension_reason TEXT, updated_at TEXT)`;
const FAILURES = `CREATE TABLE platform_failures (id TEXT PRIMARY KEY, message_type TEXT, payload_json TEXT, failure_reason TEXT,
  failed_at TEXT, retry_count INTEGER, reviewed INTEGER)`;

function suspend(db: unknown) {
  return admin.fetch(new Request("https://admin.test/admin/products/space-1/suspend", { method: "POST",
    headers: { "content-type": "application/json", "x-naelao-role": "platform_admin", "x-naelao-admin-secret": "admin-secret", "x-naelao-user-id": "operator-1" },
    body: JSON.stringify({ reason: "abuse report" }) }), { PLATFORM_SECRET: "p", ADMIN_SECRET: "admin-secret", PLATFORM_DB: db } as never);
}

describe("D19.8.8 audit rows", () => {
  it("records an admin suspension with its actor and tenant", async () => {
    const db = createFakeD1([AUDIT_LOG, PRODUCTS, FAILURES]);
    db.db.exec("INSERT INTO products VALUES ('space-1','tenant-1','active',NULL,NULL)");
    expect((await suspend(db)).status).toBe(200);
    expect(db.db.prepare("SELECT tenant_id,actor_id,actor_role,resource_type,resource_id,action FROM audit_log").all()).toEqual([
      { tenant_id: "tenant-1", actor_id: "operator-1", actor_role: "platform_admin", resource_type: "space", resource_id: "space-1", action: "suspend" },
    ]);
  });

  it("still suspends when the audit table is unavailable", async () => {
    const db = createFakeD1([PRODUCTS, FAILURES]);
    db.db.exec("INSERT INTO products VALUES ('space-1','tenant-1','active',NULL,NULL)");
    expect((await suspend(db)).status).toBe(200);
  });

  it("recordAudit does not throw when the write fails", async () => {
    await expect(recordAudit({ prepare: () => { throw new Error("down"); } } as never,
      { eventType: "x", actorId: "a", resourceType: "r", resourceId: "i", action: "a" })).resolves.toBeUndefined();
  });
});
