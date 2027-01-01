// 11.G12 unified audit view: owners and admins read one tenant-scoped timeline of membership, permission,
// approval, job and billing events. Runs the generated SQL against the real audit_log migration (0005).
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  AUDIT_VIEW_CATEGORIES,
  auditCategoryFor,
  buildUnifiedAuditQuery,
  canViewUnifiedAudit,
} from "./audit-view.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
const MIGRATION = readFileSync(fileURLToPath(new URL("../../../infra/migrations/0005_audit.sql", import.meta.url)), "utf8");

function fixture() {
  const db = new DatabaseSync(":memory:");
  db.exec(MIGRATION);
  const insert = db.prepare("INSERT INTO audit_log (id, tenant_id, actor_id, actor_type, event_type, resource_type, resource_id, event_data, created_at) VALUES (?,?,?,?,?,?,?,?,?)");
  const rows: Array<[string, string, string, string, string]> = [
    ["a1", "tenant-a", "member_added", "space_member", "2026-12-16 10:00:00"],
    ["a2", "tenant-a", "permission_granted", "space", "2026-12-16 10:01:00"],
    ["a3", "tenant-a", "approval_resolved", "approval", "2026-12-16 10:02:00"],
    ["a4", "tenant-a", "job_run_failed", "scheduled_job", "2026-12-16 10:03:00"],
    ["a5", "tenant-a", "invoice_paid", "billing", "2026-12-16 10:04:00"],
    ["a6", "tenant-a", "message_received", "chat", "2026-12-16 10:05:00"],
    ["b1", "tenant-b", "member_added", "space_member", "2026-12-16 10:06:00"],
  ];
  for (const [id, tenant, eventType, resourceType, createdAt] of rows) {
    insert.run(id, tenant, "actor-1", "user", eventType, resourceType, `res-${id}`, JSON.stringify({ id }), createdAt);
  }
  return db;
}

function run(db: InstanceType<typeof DatabaseSync>, query: { sql: string; params: unknown[] }) {
  return db.prepare(query.sql).all(...(query.params as never[])) as Array<{ id: string; event_type: string; created_at: string }>;
}

describe("11.G12 categories and viewer role", () => {
  it("maps event types to the five owner-facing categories", () => {
    expect(auditCategoryFor("member_added")).toBe("membership");
    expect(auditCategoryFor("space_member_removed")).toBe("membership");
    expect(auditCategoryFor("permission_granted")).toBe("permissions");
    expect(auditCategoryFor("role_changed")).toBe("permissions");
    expect(auditCategoryFor("approval_resolved")).toBe("approvals");
    expect(auditCategoryFor("job_run_failed")).toBe("jobs");
    expect(auditCategoryFor("scheduled_run_started")).toBe("jobs");
    expect(auditCategoryFor("invoice_paid")).toBe("billing");
    expect(auditCategoryFor("subscription_changed")).toBe("billing");
    expect(auditCategoryFor("message_received")).toBeNull();
    expect([...AUDIT_VIEW_CATEGORIES].sort()).toEqual(["actions", "approvals", "billing", "jobs", "membership", "permissions"]);
  });

  it("lets owners and admins view the unified audit, not members", () => {
    expect(canViewUnifiedAudit("owner")).toBe(true);
    expect(canViewUnifiedAudit("admin")).toBe(true);
    expect(canViewUnifiedAudit("member")).toBe(false);
    expect(canViewUnifiedAudit("")).toBe(false);
  });
});

describe("11.G12 unified query", () => {
  it("returns only the caller's tenant and only the owner-facing categories", () => {
    const db = fixture();
    const rows = run(db, buildUnifiedAuditQuery({ tenantId: "tenant-a", limit: 50 }));
    expect(rows.map(r => r.id).sort()).toEqual(["a1", "a2", "a3", "a4", "a5"]);
  });

  it("filters by a subset of categories", () => {
    const db = fixture();
    const rows = run(db, buildUnifiedAuditQuery({ tenantId: "tenant-a", categories: ["billing", "jobs"], limit: 50 }));
    expect(rows.map(r => r.id).sort()).toEqual(["a4", "a5"]);
  });

  it("pages newest-first with a keyset cursor and no duplicates", () => {
    const db = fixture();
    const first = run(db, buildUnifiedAuditQuery({ tenantId: "tenant-a", limit: 2 }));
    expect(first.map(r => r.id)).toEqual(["a5", "a4"]);
    const last = first[first.length - 1]!;
    const second = run(db, buildUnifiedAuditQuery({ tenantId: "tenant-a", limit: 2, cursor: { createdAt: last.created_at, id: last.id } }));
    expect(second.map(r => r.id)).toEqual(["a3", "a2"]);
  });

  it("rejects out-of-range page sizes and unknown categories", () => {
    expect(() => buildUnifiedAuditQuery({ tenantId: "tenant-a", limit: 0 })).toThrow(RangeError);
    expect(() => buildUnifiedAuditQuery({ tenantId: "tenant-a", limit: 5002 })).toThrow(RangeError);
    expect(() => buildUnifiedAuditQuery({ tenantId: "tenant-a", limit: 10, categories: ["secrets" as never] })).toThrow(RangeError);
  });

  it("never interpolates tenant or filter values into the SQL text", () => {
    const hostile = "x' OR '1'='1";
    const query = buildUnifiedAuditQuery({ tenantId: hostile, limit: 10, categories: ["billing"] });
    expect(query.sql).not.toContain(hostile);
    expect(query.params[0]).toBe(hostile);
    const db = fixture();
    expect(run(db, query)).toEqual([]);
  });
});

describe("P30.04 bot actions in the view", () => {
  function withActions() {
    const db = fixture();
    const insert = db.prepare("INSERT INTO audit_log (id, tenant_id, actor_id, actor_type, event_type, resource_type, resource_id, event_data, created_at) VALUES (?,'tenant-a','bot-1','bot','bot_action','bot_action',?,?,?)");
    const add = (id: string, attempt: string, data: object) => insert.run(id, attempt, JSON.stringify(data), "2026-12-16 11:00:00");
    add("c1", "try-1", { outcome: "started" });
    add("c2", "try-1", { outcome: "done" });
    add("c3", "try-2", { outcome: "started" });
    add("c4", "try-3", { outcome: "done", private_to: "ann" });
    return db;
  }
  const ids = (viewerId?: string) => run(withActions(), buildUnifiedAuditQuery({ tenantId: "tenant-a", categories: ["actions"], limit: 50, ...(viewerId ? { viewerId } : {}) })).map(r => r.id).sort();

  it("lists one entry per attempt, keeping one that never got a result", () => {
    expect(ids("ben")).toEqual(["c2", "c3"]);
    expect(ids()).toEqual(["c2", "c3"]);
  });

  it("returns a private action to its own person only", () => {
    expect(ids("ann")).toEqual(["c2", "c3", "c4"]);
    const scoped = run(withActions(), buildUnifiedAuditQuery({ tenantId: "tenant-a", spaceId: "s1", viewerId: "ann", limit: 50 }));
    expect(scoped).toEqual([]);
  });
});
