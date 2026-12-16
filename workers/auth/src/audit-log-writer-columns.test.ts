// 11.G12 / lead ruling (b): the deployed audit_log table is the 0005 shape (migrations 0005 and 0009 are both
// in the release manifest, and 0009 is CREATE TABLE IF NOT EXISTS, so 0005 wins). That shape already has
// tenant_id and event_data, which the unified view reads, but it lacks the 0009 columns that the
// packages/security writeAudit INSERT names. Migration 0355 adds those columns additively. This test builds
// the table in migration order and proves that a writer-shaped row lands and is returned by the unified view.
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { buildUnifiedAuditQuery } from "./audit-view.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
const migration = (name: string) => readFileSync(fileURLToPath(new URL(`../../../infra/migrations/${name}`, import.meta.url)), "utf8");

function migratedDb() {
  const db = new DatabaseSync(":memory:");
  db.exec(migration("0005_audit.sql"));
  db.exec(migration("0009_audit_log_v2.sql"));
  db.exec(migration("0355_audit_log_writer_columns.sql"));
  return db;
}

describe("11.G12 audit_log writer columns (migration 0355)", () => {
  it("accepts the packages/security writeAudit INSERT column list on the migrated table", () => {
    const db = migratedDb();
    // Same column list and bind order as packages/security/src/audit.ts writeAudit, plus the tenant_id the
    // unified view filters on (see the second ruling in the report: the writer must supply it).
    db.prepare(`INSERT INTO audit_log
         (id, tenant_id, event_type, actor_id, actor_role, resource_type, resource_id, action, metadata_json, ip, user_agent, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, datetime('now'))`)
      .run("w1", "tenant-a", "member_added", "actor-1", "owner", "space", "space-1", "add", "{}", "203.0.113.7", "synthetic-agent");
    const rows = db.prepare(buildUnifiedAuditQuery({ tenantId: "tenant-a", limit: 10 }).sql)
      .all(...(buildUnifiedAuditQuery({ tenantId: "tenant-a", limit: 10 }).params as never[])) as Array<{ id: string }>;
    expect(rows.map((r) => r.id)).toEqual(["w1"]);
  });

  it("defaults action and metadata_json so pre-0355 style inserts still succeed", () => {
    const db = migratedDb();
    db.prepare("INSERT INTO audit_log (id, tenant_id, event_type, actor_id, resource_type, resource_id) VALUES (?,?,?,?,?,?)")
      .run("w2", "tenant-a", "invoice_paid", "actor-1", "billing", "inv-1");
    const row = db.prepare("SELECT action, metadata_json FROM audit_log WHERE id = ?").get("w2") as { action: string; metadata_json: string };
    expect(row).toEqual({ action: "unknown", metadata_json: "{}" });
  });
});
