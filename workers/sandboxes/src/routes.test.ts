import { mintInternalToken } from "@naelao/http";
import { describe, expect, it } from "vitest";
import app from "./index.js";

class OperationD1 {
  reads: Array<{ sql: string; values: unknown[] }> = [];
  operations = [
    { id: "op_owned", tenant_id: "tenant_1", computer_id: "cmp_owned", operation: "start", status: "complete",
      error_code: null, result_json: '{"state":"running"}', updated_at: "2026-12-09T00:00:00.000Z" },
    { id: "op_other_tenant", tenant_id: "tenant_2", computer_id: "cmp_other_tenant", operation: "start", status: "complete" },
    { id: "op_other_owner", tenant_id: "tenant_1", computer_id: "cmp_other_owner", operation: "sleep", status: "complete" },
    { id: "op_deleted", tenant_id: "tenant_1", computer_id: "cmp_deleted", operation: "start", status: "complete" },
    { id: "op_erased", tenant_id: "tenant_1", computer_id: "cmp_erased", operation: "start", status: "complete" },
  ];
  computers = [
    { id: "cmp_owned", tenant_id: "tenant_1", owner_id: "user_1", space_id: "space_1", project_id: "project_1", deleted_at: null },
    { id: "cmp_other_tenant", tenant_id: "tenant_2", owner_id: "user_1", space_id: "space_2", project_id: "project_2", deleted_at: null },
    { id: "cmp_other_owner", tenant_id: "tenant_1", owner_id: "user_2", space_id: "space_1", project_id: "project_1", deleted_at: null },
    { id: "cmp_deleted", tenant_id: "tenant_1", owner_id: "user_1", space_id: "space_1", project_id: "project_1", deleted_at: "2026-12-08T00:00:00.000Z" },
    { id: "cmp_erased", tenant_id: "tenant_1", owner_id: "user_1", space_id: "space_1", project_id: "project_1", deleted_at: null, erased: true },
  ];

  prepare(sql: string) {
    let values: unknown[] = [];
    const db = this;
    const statement = {
      bind(...bound: unknown[]) { values = bound; return statement; },
      async first<T>() {
        db.reads.push({ sql, values });
        const [id, tenantId, ownerId] = values;
        const operation = db.operations.find(row => row.id === id && row.tenant_id === tenantId);
        const computer = operation && db.computers.find(row => row.id === operation.computer_id
          && row.tenant_id === tenantId && row.owner_id === ownerId && row.deleted_at === null && row.erased !== true);
        return (operation && computer ? { ...operation } : null) as T | null;
      },
    };
    return statement;
  }
}

describe("Sandboxes operation status route", () => {
  it("returns only the current owner's operation and hides foreign, deleted, and erased rows", async () => {
    const secret = "sandbox-operation-test-secret";
    const ownerToken = await mintInternalToken(secret, "tenant_1");
    const otherTenantToken = await mintInternalToken(secret, "tenant_2");
    const db = new OperationD1();
    const env = { PLATFORM_DB: db as unknown as D1Database, PLATFORM_SECRET: secret };
    const request = (id: string, tenantId: string, userId: string, token?: string) => app.fetch(new Request(`https://sandbox/operations/${id}`, {
      headers: {
        "x-naelao-tenant-id": tenantId,
        "x-naelao-user-id": userId,
        "x-naelao-role": "owner",
        ...(token ? { "x-naelao-internal-token": token } : {}),
      },
    }), env);

    expect((await request("op_owned", "tenant_1", "user_1")).status).toBe(403);
    expect(db.reads).toHaveLength(0);
    const accepted = await request("op_owned", "tenant_1", "user_1", ownerToken);
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toEqual({ operation: {
      id: "op_owned", type: "start", status: "complete", errorCode: null,
      result: { state: "running" }, updatedAt: "2026-12-09T00:00:00.000Z",
    } });

    for (const id of ["op_other_tenant", "op_other_owner", "op_deleted", "op_erased", "op_missing"]) {
      expect((await request(id, "tenant_1", "user_1", ownerToken)).status).toBe(404);
    }
    const tenantTwoOwner = await request("op_other_tenant", "tenant_2", "user_1", otherTenantToken);
    expect(tenantTwoOwner.status).toBe(200);
    expect(await tenantTwoOwner.json()).toMatchObject({ operation: { id: "op_other_tenant" } });
    expect((await request("op_owned", "tenant_1", "user_2", ownerToken)).status).toBe(404);
    expect(db.reads).toHaveLength(8);
    expect(db.reads.every(read => read.sql.includes("workspace_erasure_tombstones"))).toBe(true);
    expect(db.reads.every(read => read.sql.includes("o.tenant_id=? AND c.owner_id=? AND c.deleted_at IS NULL"))).toBe(true);
    expect(db.reads[0]?.values).toEqual(["op_owned", "tenant_1", "user_1"]);
  });
});
