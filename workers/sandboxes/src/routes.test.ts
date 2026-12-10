import { mintInternalToken } from "@naelao/http";
import { afterEach, describe, expect, it, vi } from "vitest";
import app from "./index.js";

class OperationD1 {
  reads: Array<{ sql: string; values: unknown[] }> = [];
  operations = [
    { id: "op_owned", tenant_id: "tenant_1", computer_id: "cmp_owned", operation: "start", status: "complete",
      error_code: null, result_json: '{"state":"running"}', updated_at: "2026-12-09T00:00:00.000Z" },
    { id: "op_pending", tenant_id: "tenant_1", computer_id: "cmp_owned", operation: "start", status: "running",
      error_code: null, result_json: null, updated_at: "2026-12-09T00:01:00.000Z" },
    { id: "op_failed", tenant_id: "tenant_1", computer_id: "cmp_owned", operation: "start", status: "failed",
      error_code: "agent37_execution_key_check_failed", result_json: null, updated_at: "2026-12-09T00:02:00.000Z" },
    { id: "op_indeterminate", tenant_id: "tenant_1", computer_id: "cmp_owned", operation: "sleep", status: "indeterminate",
      error_code: "agent37_transition_outcome_unknown", result_json: null, updated_at: "2026-12-09T00:03:00.000Z" },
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

class SyncD1 {
  reads: Array<{ sql: string; values: unknown[] }> = [];
  prepare(sql: string) {
    let values: unknown[] = [];
    const db = this;
    const statement = {
      bind(...bound: unknown[]) { values = bound; return statement; },
      async first<T>() {
        db.reads.push({ sql, values });
        return (values[0] === "cmp_owned" && values[1] === "tenant_1" && values[2] === "user_1"
          ? { id: "cmp_owned", filesystem_id: "fs_1", state: "running", tenant_id: "tenant_1", space_id: "space_1", project_id: "project_1" }
          : null) as T | null;
      },
    };
    return statement;
  }
}

class DeleteD1 {
  reads: Array<{ sql: string; values: unknown[] }> = [];
  writes = 0;
  prepare(sql: string) {
    let values: unknown[] = [];
    const db = this;
    const statement = {
      bind(...bound: unknown[]) { values = bound; return statement; },
      async first<T>() { db.reads.push({ sql, values }); return null as T | null; },
      async run() { db.writes += 1; return { success: true, meta: { changes: 1 } }; },
    };
    return statement;
  }
}

class NoAccessD1 {
  calls = 0;
  prepare() { this.calls += 1; throw new Error("unexpected_database_access"); }
}

class ProviderCostReceiptRouteD1 {
  readonly rows = new Map<string, Record<string, unknown>>();
  private prepareCalls = 0;
  prepare(sql: string) {
    let values: unknown[] = [];
    const db = this;
    const statement = {
      bind(...bound: unknown[]) { values = bound; return statement; },
      async run() {
        if (!sql.includes("INSERT OR IGNORE INTO sandbox_provider_cost_receipts")) throw new Error("unexpected_write");
        const row = {
          id: values[0], tenant_id: values[1], provider: values[2], statement_ref_hash: values[3], receipt_ref_hash: values[4],
          account_ref_hash: values[5], allocation_ref_hash: values[6], usage_kind: values[7], period_start: values[8], period_end: values[9],
          quantity_micros: values[10], provider_cost_micros: values[11], currency: values[12], evidence_sha256: values[13],
          provenance: "operator_imported", imported_by: values[14], imported_at: values[15],
        };
        if (db.rows.has(String(row.id))) return { success: true, meta: { changes: 0 } };
        db.rows.set(String(row.id), row);
        return { success: true, meta: { changes: 1 } };
      },
      async first<T>() {
        if (!sql.includes("FROM sandbox_provider_cost_receipts WHERE id=? AND tenant_id=?")) throw new Error("unexpected_read");
        const row = db.rows.get(String(values[0]));
        return (row?.tenant_id === values[1] ? row : null) as T | null;
      },
      async all<T>() {
        if (!sql.includes("FROM sandbox_provider_cost_receipts WHERE tenant_id=?")) throw new Error("unexpected_summary");
        const [tenantId, provider, currency, periodStart, periodEnd] = values;
        const rows = [...db.rows.values()].filter(row => row.tenant_id === tenantId && row.provider === provider && row.currency === currency
          && String(row.period_start) >= String(periodStart) && String(row.period_end) <= String(periodEnd));
        const kinds = [...new Set(rows.map(row => row.usage_kind))];
        return { results: kinds.map(kind => {
          const group = rows.filter(row => row.usage_kind === kind);
          return { usage_kind: kind, receipt_count: group.length,
            quantity_micros: group.reduce((total, row) => total + Number(row.quantity_micros), 0),
            provider_cost_micros: group.reduce((total, row) => total + Number(row.provider_cost_micros), 0),
            statement_count: new Set(group.map(row => row.statement_ref_hash)).size };
        }) } as T;
      },
    };
    db.prepareCalls += 1;
    return statement;
  }
  async batch(statements: Array<{ run: () => Promise<unknown> }>) { return Promise.all(statements.map(statement => statement.run())); }
  get preparedStatements() { return this.prepareCalls; }
}

class TemplateDisableD1 {
  readonly batchCalls: Array<{sql:string;values:unknown[]}> = [];
  prepare(sql:string) {
    let values:unknown[]=[];
    const statement={sql,get values(){return values;},bind(...bound:unknown[]){values=bound;return statement;}};
    return statement;
  }
  async batch(statements:unknown[]) {
    for(const statement of statements as Array<{sql:string;values:unknown[]}>)this.batchCalls.push({sql:statement.sql,values:[...statement.values]});
    return statements.map(()=>({success:true,meta:{changes:1}}));
  }
}

class ReconciliationD1 {
  rows = new Map<string, Record<string, unknown>>();
  writes = 0;
  prepare(sql: string) {
    let values: unknown[] = [];
    const db = this;
    const statement = {
      bind(...bound: unknown[]) { values = bound; return statement; },
      async run() {
        if (!sql.includes("INSERT OR IGNORE INTO sandbox_billing_reconciliations")) throw new Error("unexpected_write");
        db.writes += 1;
        const key = values.slice(1, 6).join(":");
        if (db.rows.has(key)) return { success: true, meta: { changes: 0 } };
        db.rows.set(key, {
          id: values[0], measured_micros: values[6], provider_micros: values[7], variance_micros: values[8], status: values[9],
        });
        return { success: true, meta: { changes: 1 } };
      },
      async first<T>() {
        if (!sql.includes("FROM sandbox_billing_reconciliations")) throw new Error("unexpected_read");
        return (db.rows.get(values.join(":")) ?? null) as T | null;
      },
    };
    return statement;
  }
}

class ConnectionD1 {
  readonly rows = new Map<string, { id: string; payload_hash: string }>();
  readonly writes: unknown[][] = [];
  prepareCalls = 0;
  prepare(sql: string) {
    this.prepareCalls += 1;
    let values: unknown[] = [];
    const db = this;
    const statement = {
      bind(...bound: unknown[]) { values = bound; return statement; },
      async first<T>() {
        if (!sql.includes("SELECT id,payload_hash FROM sandbox_connections")) return null as T | null;
        const row = db.rows.get(`${values[0]}:${values[1]}:${values[2]}`);
        return (row ? { ...row } : null) as T | null;
      },
      async run() {
        db.writes.push([...values]);
        if (sql.includes("INSERT INTO sandbox_connections")) {
          db.rows.set(`${values[1]}:${values[2]}:${values[10]}`, {
            id: String(values[0]), payload_hash: String(values[11]),
          });
        }
        return { success: true, meta: { changes: 1 } };
      },
    };
    return statement;
  }
}

class DeniedConnectionD1 {
  readonly reads: Array<{ sql: string; values: unknown[] }> = [];
  writes = 0;
  scans = 0;
  prepare(sql: string) {
    let values: unknown[] = [];
    const db = this;
    const statement = {
      bind(...bound: unknown[]) { values = bound; return statement; },
      async first<T>() { db.reads.push({ sql, values }); return null as T | null; },
      async all<T>() { db.scans += 1; return { results: [] as T[] }; },
      async run() { db.writes += 1; return { success: true, meta: { changes: 1 } }; },
    };
    return statement;
  }
}

class OwnedConnectionDeleteD1 {
  readonly reads: Array<{ sql: string; values: unknown[] }> = [];
  readonly writes: Array<{ sql: string; values: unknown[] }> = [];
  prepare(sql: string) {
    let values: unknown[] = [];
    const db = this;
    const statement = {
      bind(...bound: unknown[]) { values = bound; return statement; },
      async first<T>() {
        db.reads.push({ sql, values });
        if (sql.includes("FROM sandbox_connections") && sql.includes("WHERE id=? AND tenant_id=? AND owner_id=?")
          && values[0] === "conn_owned" && values[1] === "tenant_1" && values[2] === "user_1")
          return { id: "conn_owned", status: "active" } as T;
        if (sql.includes("FROM sandbox_provider_deletion_operations") && sql.includes("WHERE connection_id=?")) return null as T | null;
        throw new Error("unexpected_read");
      },
      async all<T>() {
        db.reads.push({ sql, values });
        if ((sql.includes("FROM sandbox_computers") && sql.includes("WHERE connection_id=?"))
          || sql.includes("FROM sandbox_agentport_shares s JOIN sandbox_computers c")) return { results: [] as T[] };
        throw new Error("unexpected_scan");
      },
      async run() {
        db.writes.push({ sql, values });
        return { success: true, meta: { changes: 1 } };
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

  it("returns an in-flight operation as accepted with its current status", async () => {
    const secret = "sandbox-operation-test-secret";
    const token = await mintInternalToken(secret, "tenant_1");
    const db = new OperationD1();
    const env = { PLATFORM_DB: db as unknown as D1Database, PLATFORM_SECRET: secret };
    const response = await app.fetch(new Request("https://sandbox/operations/op_pending", {
      headers: {
        "x-naelao-tenant-id": "tenant_1",
        "x-naelao-user-id": "user_1",
        "x-naelao-role": "owner",
        "x-naelao-internal-token": token,
      },
    }), env);

    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ operation: {
      id: "op_pending", type: "start", status: "running", errorCode: null, result: null,
      updatedAt: "2026-12-09T00:01:00.000Z",
    } });
    expect(db.reads).toHaveLength(1);
    expect(db.reads[0]?.values).toEqual(["op_pending", "tenant_1", "user_1"]);
  });

  it("returns a failed terminal operation with its stored error code", async () => {
    const secret = "sandbox-operation-test-secret";
    const token = await mintInternalToken(secret, "tenant_1");
    const db = new OperationD1();
    const env = { PLATFORM_DB: db as unknown as D1Database, PLATFORM_SECRET: secret };
    const response = await app.fetch(new Request("https://sandbox/operations/op_failed", {
      headers: {
        "x-naelao-tenant-id": "tenant_1",
        "x-naelao-user-id": "user_1",
        "x-naelao-role": "owner",
        "x-naelao-internal-token": token,
      },
    }), env);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ operation: {
      id: "op_failed", type: "start", status: "failed", errorCode: "agent37_execution_key_check_failed",
      result: null, updatedAt: "2026-12-09T00:02:00.000Z",
    } });
    expect(db.reads).toHaveLength(1);
    expect(db.reads[0]?.values).toEqual(["op_failed", "tenant_1", "user_1"]);
  });

  it("keeps an indeterminate operation accepted with its stored error code", async () => {
    const secret = "sandbox-operation-test-secret";
    const token = await mintInternalToken(secret, "tenant_1");
    const db = new OperationD1();
    const env = { PLATFORM_DB: db as unknown as D1Database, PLATFORM_SECRET: secret };
    const response = await app.fetch(new Request("https://sandbox/operations/op_indeterminate", {
      headers: {
        "x-naelao-tenant-id": "tenant_1",
        "x-naelao-user-id": "user_1",
        "x-naelao-role": "owner",
        "x-naelao-internal-token": token,
      },
    }), env);

    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ operation: {
      id: "op_indeterminate", type: "sleep", status: "indeterminate", errorCode: "agent37_transition_outcome_unknown",
      result: null, updatedAt: "2026-12-09T00:03:00.000Z",
    } });
    expect(db.reads).toHaveLength(1);
    expect(db.reads[0]?.values).toEqual(["op_indeterminate", "tenant_1", "user_1"]);
  });
});

describe("Sandboxes computer sync route", () => {
  it("scopes the computer lookup to its current owner and only then forwards to the workspace bridge", async () => {
    const secret = "sandbox-sync-test-secret";
    const token = await mintInternalToken(secret, "tenant_1");
    const db = new SyncD1();
    const forwarded: Request[] = [];
    const env = {
      PLATFORM_DB: db as unknown as D1Database,
      PLATFORM_SECRET: secret,
      AGENTS_WORKER: { async fetch(request: Request) { forwarded.push(request); return Response.json({ snapshotId: "snap_1" }); } },
    };
    const request = (userId: string, body: Record<string, unknown> = { operation: "snapshot" }) => app.fetch(new Request("https://sandbox/computers/cmp_owned/sync", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-naelao-tenant-id": "tenant_1",
        "x-naelao-user-id": userId,
        "x-naelao-role": "owner",
        "x-naelao-internal-token": token,
      },
      body: JSON.stringify(body),
    }), env);

    expect((await request("user_2")).status).toBe(404);
    expect(forwarded).toHaveLength(0);
    const unsupported = await request("user_1", { operation: "unsupported" });
    expect(unsupported.status).toBe(400);
    expect(await unsupported.json()).toMatchObject({ error_code: "invalid_sync_operation" });
    expect(forwarded).toHaveLength(0);
    const response = await request("user_1");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ snapshotId: "snap_1" });
    expect(db.reads).toHaveLength(3);
    expect(db.reads.every(read => read.sql.includes("id=? AND tenant_id=? AND owner_id=?")
      && read.sql.includes("filesystem_mode='snapshot_diff'")
      && read.sql.includes("workspace_erasure_tombstones"))).toBe(true);
    expect(db.reads[0]?.values).toEqual(["cmp_owned", "tenant_1", "user_2"]);
    expect(db.reads.slice(1).map(read => read.values)).toEqual([
      ["cmp_owned", "tenant_1", "user_1"],
      ["cmp_owned", "tenant_1", "user_1"],
    ]);
    const sent = forwarded[0];
    expect(sent?.url).toBe("http://agents-worker/internal/sandbox-workspaces/snapshot");
    expect(sent?.headers.get("x-naelao-tenant-id")).toBe("tenant_1");
    expect(sent?.headers.get("x-naelao-user-id")).toBe("user_1");
    expect(await sent?.json()).toEqual({ filesystemId: "fs_1", computerId: "cmp_owned" });
  });

  it("maps stageBlob and publish requests to their canonical workspace bridge operations", async () => {
    const secret = "sandbox-sync-operation-test-secret";
    const token = await mintInternalToken(secret, "tenant_1");
    const db = new SyncD1();
    const forwarded: Request[] = [];
    const env = {
      PLATFORM_DB: db as unknown as D1Database,
      PLATFORM_SECRET: secret,
      AGENTS_WORKER: { async fetch(request: Request) {
        forwarded.push(request);
        return Response.json({ accepted: true });
      } },
    };
    const request = (body: Record<string, unknown>) => app.fetch(new Request("https://sandbox/computers/cmp_owned/sync", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-naelao-tenant-id": "tenant_1",
        "x-naelao-user-id": "user_1",
        "x-naelao-role": "owner",
        "x-naelao-internal-token": token,
      },
      body: JSON.stringify(body),
    }), env);

    const staged = await request({ operation: "stageBlob", snapshotId: "snap_1", sha256: "a".repeat(64), contentBase64: "YmxvYg==" });
    expect(staged.status).toBe(200);
    expect(await staged.json()).toEqual({ accepted: true });
    const published = await request({
      operation: "publish", snapshotId: "snap_1", idempotencyKey: "publish_1", changes: [{ path: "src/main.ts", blobId: "swb_1", expectedHash: "b".repeat(64) }],
    });
    expect(published.status).toBe(200);
    expect(await published.json()).toEqual({ accepted: true });

    expect(forwarded.map(item => new URL(item.url).pathname)).toEqual([
      "/internal/sandbox-workspaces/blobs",
      "/internal/sandbox-workspaces/publish",
    ]);
    expect(await forwarded[0]?.json()).toEqual({
      filesystemId: "fs_1", computerId: "cmp_owned", snapshotId: "snap_1", sha256: "a".repeat(64), contentBase64: "YmxvYg==",
    });
    expect(await forwarded[1]?.json()).toEqual({
      filesystemId: "fs_1", computerId: "cmp_owned", snapshotId: "snap_1", idempotencyKey: "publish_1",
      changes: [{ path: "src/main.ts", blobId: "swb_1", expectedHash: "b".repeat(64) }],
    });
    expect(forwarded.every(item => item.headers.get("x-naelao-tenant-id") === "tenant_1"
      && item.headers.get("x-naelao-user-id") === "user_1")).toBe(true);
  });
});

describe("Sandboxes workspace sync early errors", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    { code: "computer_not_writable", state: "recovery_required", body: "{}", status: 409 },
    { code: "filesystem_bridge_unavailable", state: "running", noBridge: true, body: "{}", status: 503 },
    { code: "invalid_sync_request", state: "running", body: "{", status: 400 },
    { code: "request_body_too_large", state: "running", body: " ".repeat(6 * 1024 * 1024 + 1), status: 413 },
  ] satisfies Array<{ code: string; state: string; noBridge?: boolean; body: string; status: number }>)(
    "rejects $code without publishing or changing storage",
    async ({ code, state, noBridge, body, status }) => {
      const secret = "synthetic-workspace-sync";
      const dispatch = vi.fn(async () => { throw new Error("unexpected bridge request"); });
      vi.stubGlobal("fetch", dispatch);
      const row = { id: "cmp_owned", filesystem_id: "fs_1", state, tenant_id: "tenant_1", space_id: "space_1", project_id: "project_1" };
      const write = vi.fn();
      const batch = vi.fn();
      const bind = vi.fn(() => ({ first: async () => ({ ...row }), run: write }));
      const response = await app.fetch(new Request("https://sandbox.test/computers/cmp_owned/sync", {
        method: "POST", body, headers: { "x-naelao-tenant-id": "tenant_1", "x-naelao-user-id": "user_1", "x-naelao-role": "owner",
          "x-naelao-internal-token": await mintInternalToken(secret, "tenant_1") },
      }), {
        PLATFORM_SECRET: secret,
        PLATFORM_DB: { prepare: () => ({ bind }), batch } as unknown as D1Database,
        ...(noBridge ? {} : { AGENTS_WORKER: { fetch: dispatch } as unknown as Fetcher }),
      });
      expect(response.status).toBe(status);
      expect(await response.json()).toMatchObject({ error_code: code });
      expect(bind.mock.calls).toEqual([["cmp_owned", "tenant_1", "user_1"]]);
      expect(write).not.toHaveBeenCalled();
      expect(batch).not.toHaveBeenCalled();
      expect(dispatch).not.toHaveBeenCalled();
    },
  );
});

describe("Sandboxes computer deletion route", () => {
  it("hides another owner's computer before any deletion or provider-revocation write", async () => {
    const secret = "sandbox-delete-test-secret";
    const token = await mintInternalToken(secret, "tenant_1");
    const db = new DeleteD1();
    const env = { PLATFORM_DB: db as unknown as D1Database, PLATFORM_SECRET: secret };
    const response = await app.fetch(new Request("https://sandbox/computers/cmp_private", {
      method: "DELETE",
      headers: {
        "x-naelao-tenant-id": "tenant_1",
        "x-naelao-user-id": "user_2",
        "x-naelao-role": "owner",
        "x-naelao-internal-token": token,
      },
    }), env);

    expect(response.status).toBe(404);
    expect(db.reads).toHaveLength(1);
    expect(db.reads[0]?.sql).toContain("id=? AND tenant_id=? AND owner_id=? AND deleted_at IS NULL");
    expect(db.reads[0]?.sql).toContain("workspace_erasure_tombstones");
    expect(db.reads[0]?.values).toEqual(["cmp_private", "tenant_1", "user_2"]);
    expect(db.writes).toBe(0);
  });
});

describe("Sandboxes estimate route", () => {
  it("returns the existing deterministic estimate contract without external dispatch", async () => {
    const secret = "sandbox-estimate-test-secret";
    const token = await mintInternalToken(secret, "tenant_1");
    const env = { PLATFORM_SECRET: secret };
    const request = (body: unknown) => app.fetch(new Request("https://sandbox/estimates", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-naelao-tenant-id": "tenant_1",
        "x-naelao-user-id": "user_1",
        "x-naelao-role": "owner",
        "x-naelao-internal-token": token,
      },
      body: JSON.stringify(body),
    }), env);

    const estimate = await request({ provider: "agent37", resources: { cpu: 2, memoryMiB: 4096, diskGiB: 4 }, allocatedPercent: 0.5 });
    expect(estimate.status).toBe(200);
    const payload = await estimate.json() as { estimate: Record<string, unknown> };
    expect(payload.estimate).toMatchObject({
      provider: "agent37",
      currency: "USD",
      micros: 3_960_000,
      assumptions: ["allocated_cpu_percent=0.5", "instance_type=default", "compute_multiplier=1x", "RAM and disk charged while allocated"],
      source: "https://www.agent37.com/docs/agents-api/billing",
    });
    expect(payload.estimate.observedAt).toEqual(expect.stringMatching(/^\d{4}-\d\d-\d\dT/));
    expect((await request({ provider: "unknown", resources: { cpu: 2, memoryMiB: 4096, diskGiB: 4 }, allocatedPercent: 0.5 })).status).toBe(400);

    for (const [instanceType, micros, multiplier] of [
      ["performance", 6_360_000, "4x"],
      ["vm", 5_160_000, "2.5x"],
    ] as const) {
      const response = await request({
        provider: "agent37",
        resources: { cpu: 2, memoryMiB: 4096, diskGiB: 4 },
        allocatedPercent: 0.5,
        instanceType,
      });
      expect(response.status).toBe(200);
      const { estimate: variant } = await response.json() as { estimate: Record<string, unknown> };
      expect(variant.micros).toBe(micros);
      expect(variant.assumptions).toContain(`instance_type=${instanceType}`);
      expect(variant.assumptions).toContain(`compute_multiplier=${multiplier}`);
    }
    const unsupported = await request({
      provider: "agent37",
      resources: { cpu: 2, memoryMiB: 4096, diskGiB: 4 },
      allocatedPercent: 0.5,
      instanceType: "unsupported",
    });
    expect(unsupported.status).toBe(400);
    expect(await unsupported.json()).toMatchObject({ error_code: "invalid_estimate_request" });
  });
});

describe("Sandboxes provider catalog route", () => {
  it("requires the internal router signature and keeps runtime rollout gated", async () => {
    const secret = "sandbox-provider-catalog-route-secret";
    const token = await mintInternalToken(secret, "tenant_1");
    const env = { PLATFORM_SECRET: secret, AGENT37_RUNTIME_ENABLED: "false" };
    const request = (withToken: boolean) => app.fetch(new Request("https://sandbox/providers", {
      headers: {
        "x-naelao-tenant-id": "tenant_1", "x-naelao-user-id": "user_1", "x-naelao-role": "owner",
        ...(withToken ? { "x-naelao-internal-token": token } : {}),
      },
    }), env);

    expect((await request(false)).status).toBe(403);
    const response = await request(true);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      providers: expect.arrayContaining([expect.objectContaining({ id: "agent37", status: "gated", reasonCode: "agent37_runtime_rollout_disabled" })]),
      autoSchedulingEnabled: false,
    });
  });
});

describe("Sandboxes provider cost receipt operator routes", () => {
  it("denies missing billing-operator proof before receipt database access", async () => {
    const secret = "sandbox-receipt-route-test-secret";
    const token = await mintInternalToken(secret, "tenant_1");
    const db = new NoAccessD1();
    const env = {
      PLATFORM_DB: db as unknown as D1Database,
      PLATFORM_SECRET: secret,
      SANDBOX_BILLING_OPERATOR_SECRET: "synthetic-billing-operator-secret",
    };
    const headers = {
      "x-naelao-tenant-id": "tenant_1",
      "x-naelao-user-id": "user_1",
      "x-naelao-role": "owner",
      "x-naelao-internal-token": token,
    };

    const imported = await app.fetch(new Request("https://sandbox/ops/provider-cost-receipts", {
      method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify({ receipts: [] }),
    }), env);
    const summarized = await app.fetch(new Request("https://sandbox/ops/provider-cost-receipts?provider=agent37&periodStart=2026-12-01&periodEnd=2027-01-01", {
      headers,
    }), env);

    expect(imported.status).toBe(403);
    expect(summarized.status).toBe(403);
    expect(db.calls).toBe(0);
  });

  it("imports, replays, and summarizes an authorized synthetic receipt within its tenant", async () => {
    const secret = "sandbox-receipt-route-test-secret";
    const operatorSecret = "synthetic-billing-operator-secret";
    const tokenA = await mintInternalToken(secret, "tenant_1");
    const tokenB = await mintInternalToken(secret, "tenant_2");
    const db = new ProviderCostReceiptRouteD1();
    const env = {
      PLATFORM_DB: db as unknown as D1Database,
      PLATFORM_SECRET: secret,
      SANDBOX_BILLING_OPERATOR_SECRET: operatorSecret,
    };
    const receipt = {
      provider: "agent37", statementRef: "synthetic-statement-nov", receiptRef: "synthetic-receipt-1",
      accountRef: "synthetic-provider-account", allocationRef: "synthetic-allocation", usageKind: "compute",
      periodStart: "2026-11-01T00:00:00.000Z", periodEnd: "2026-12-01T00:00:00.000Z",
      quantityMicros: 3_600_000_000, providerCostMicros: 225_000, currency: "USD", evidenceSha256: "a".repeat(64),
    };
    const send = (tenantId: string, token: string, method: "POST" | "GET", body?: unknown) => app.fetch(new Request(
      `https://sandbox/ops/provider-cost-receipts${method === "GET" ? "?provider=agent37&periodStart=2026-11-01T00%3A00%3A00.000Z&periodEnd=2026-12-01T00%3A00%3A00.000Z" : ""}`,
      {
        method,
        headers: {
          "x-naelao-tenant-id": tenantId,
          "x-naelao-user-id": "synthetic-owner",
          "x-naelao-role": "owner",
          "x-naelao-internal-token": token,
          "x-sandbox-billing-operator-key": operatorSecret,
          "x-sandbox-billing-operator-id": "synthetic-operator",
          ...(body ? { "content-type": "application/json" } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      },
    ), env);

    const first = await send("tenant_1", tokenA, "POST", { receipts: [receipt] });
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ inserted: 1, replayed: 0, provenance: "operator_imported" });
    const replay = await send("tenant_1", tokenA, "POST", { receipts: [receipt] });
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual({ inserted: 0, replayed: 1, provenance: "operator_imported" });

    const summary = await send("tenant_1", tokenA, "GET");
    expect(summary.status).toBe(200);
    expect(await summary.json()).toMatchObject({
      provider: "agent37", provenance: "operator_imported",
      usage: [{ kind: "compute", receiptCount: 1, quantityMicros: 3_600_000_000, providerCostMicros: 225_000, statementCount: 1 }],
    });
    const otherTenantSummary = await send("tenant_2", tokenB, "GET");
    expect(otherTenantSummary.status).toBe(200);
    expect(await otherTenantSummary.json()).toMatchObject({ provider: "agent37", usage: [] });

    expect(db.rows.size).toBe(1);
    const stored = [...db.rows.values()][0]!;
    expect(stored).toMatchObject({ tenant_id: "tenant_1", imported_by: "synthetic-operator", provenance: "operator_imported" });
    expect(JSON.stringify(stored)).not.toContain("synthetic-provider-account");
    expect(JSON.stringify(stored)).not.toContain("synthetic-allocation");
  });
});

describe("Sandboxes template disable operator route", () => {
  it("denies missing runtime-operator proof before any template mutation", async () => {
    const secret = "sandbox-template-route-test-secret";
    const token = await mintInternalToken(secret, "tenant_1");
    const db = new NoAccessD1();
    const env = {
      PLATFORM_DB: db as unknown as D1Database,
      PLATFORM_SECRET: secret,
      SANDBOX_RUNTIME_OPERATOR_SECRET: "synthetic-runtime-operator-secret",
    };
    const request = (withToken: boolean) => app.fetch(new Request("https://sandbox/operator/templates/node/2026-11/disable", {
      method: "POST",
      headers: {
        "x-naelao-tenant-id": "tenant_1",
        "x-naelao-user-id": "user_1",
        "x-naelao-role": "owner",
        ...(withToken ? { "x-naelao-internal-token": token } : {}),
        "x-runtime-operator-id": "synthetic-operator",
      },
    }), env);

    expect((await request(false)).status).toBe(403);
    expect(db.calls).toBe(0);
    expect((await request(true)).status).toBe(403);
    expect(db.calls).toBe(0);
  });

  it("records an authorized synthetic disable and its operator audit together", async () => {
    const secret = "sandbox-template-route-test-secret";
    const operatorSecret = "synthetic-runtime-operator-secret";
    const token = await mintInternalToken(secret, "tenant_1");
    const db = new TemplateDisableD1();
    const response = await app.fetch(new Request("https://sandbox/operator/templates/node/2026-11/disable", {
      method: "POST",
      headers: {
        "x-naelao-tenant-id": "tenant_1",
        "x-naelao-user-id": "user_1",
        "x-naelao-role": "member",
        "x-naelao-internal-token": token,
        "x-runtime-operator-secret": operatorSecret,
        "x-runtime-operator-id": "synthetic-operator",
      },
    }), {
      PLATFORM_DB: db as never,
      PLATFORM_SECRET: secret,
      SANDBOX_RUNTIME_OPERATOR_SECRET: operatorSecret,
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({templateId:"node",version:"2026-11",status:"disabled"});
    expect(db.batchCalls).toHaveLength(2);
    expect(db.batchCalls[0]).toMatchObject({sql:expect.stringContaining("UPDATE sandbox_template_versions SET status='disabled'"),values:["node","2026-11"]});
    expect(db.batchCalls[1]?.sql).toContain("INSERT INTO sandbox_template_audit");
    expect(db.batchCalls[1]?.values.slice(1,4)).toEqual(["node","2026-11","synthetic-operator"]);
  });
});

describe("Sandboxes provider connection create route", () => {
  it("replays an identical idempotency key without a second insert", async () => {
    const secret = "sandbox-connection-test-secret";
    const token = await mintInternalToken(secret, "tenant_1");
    const db = new ConnectionD1();
    const env = { PLATFORM_DB: db as unknown as D1Database, PLATFORM_SECRET: secret };
    const request = (apiKey = "synthetic-api-key") => app.fetch(new Request("https://sandbox/connections", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": "synthetic-connection-create-1",
        "x-naelao-tenant-id": "tenant_1",
        "x-naelao-user-id": "user_1",
        "x-naelao-role": "owner",
        "x-naelao-internal-token": token,
      },
      body: JSON.stringify({ provider: "agent37", credentials: { apiKey, instanceKey: "synthetic-instance-key" }, region: "test-region" }),
    }), env);

    const created = await request();
    expect(created.status).toBe(201);
    const first = await created.json() as { connection: { id: string; status: string } };
    const replay = await request();
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual({ connection: { id: first.connection.id, provider: "agent37", status: "configured_unverified" } });
    expect(db.writes).toHaveLength(1);
    expect(db.writes[0]?.slice(1, 3)).toEqual(["tenant_1", "user_1"]);
    expect(db.writes[0]?.[10]).toBe("synthetic-connection-create-1");
    expect(db.writes[0]?.[8]).not.toBe("synthetic-api-key");
    expect(db.writes[0]?.[8]).not.toBe("synthetic-instance-key");

    const conflict = await request("changed-synthetic-api-key");
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({ error_code: "idempotency_conflict" });
    expect(db.writes).toHaveLength(1);
  });

  it("allows an editor to create a user-owned connection and denies a viewer before database access", async () => {
    const secret = "sandbox-connection-test-secret";
    const token = await mintInternalToken(secret, "tenant_1");
    const db = new ConnectionD1();
    const env = { PLATFORM_DB: db as unknown as D1Database, PLATFORM_SECRET: secret };
    const send = (role: string, userId: string) => app.fetch(new Request("https://sandbox/connections", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": `synthetic-connection-${role}`,
        "x-naelao-tenant-id": "tenant_1",
        "x-naelao-user-id": userId,
        "x-naelao-role": role,
        "x-naelao-internal-token": token,
      },
      body: JSON.stringify({ provider: "agent37", credentials: { apiKey: "synthetic-api-key", instanceKey: "synthetic-instance-key" } }),
    }), env);

    const denied = await send("viewer", "viewer-user");
    expect(denied.status).toBe(403);
    expect(db.prepareCalls).toBe(0);
    expect(db.writes).toHaveLength(0);

    const accepted = await send("editor", "editor-user");
    expect(accepted.status).toBe(201);
    expect(db.prepareCalls).toBe(2);
    expect(db.writes).toHaveLength(1);
    expect(db.writes[0]?.slice(1, 3)).toEqual(["tenant_1", "editor-user"]);
    expect(db.writes[0]?.[10]).toBe("synthetic-connection-editor");
  });
});

describe("Sandboxes provider connection delete route", () => {
  it("hides another owner's connection before listing computers or revoking anything", async () => {
    const secret = "sandbox-connection-delete-test-secret";
    const token = await mintInternalToken(secret, "tenant_1");
    const db = new DeniedConnectionD1();
    const response = await app.fetch(new Request("https://sandbox/connections/conn_private", {
      method: "DELETE",
      headers: {
        "x-naelao-tenant-id": "tenant_1",
        "x-naelao-user-id": "user_2",
        "x-naelao-role": "owner",
        "x-naelao-internal-token": token,
      },
    }), { PLATFORM_DB: db as unknown as D1Database, PLATFORM_SECRET: secret });

    expect(response.status).toBe(404);
    expect(db.reads).toHaveLength(1);
    expect(db.reads[0]?.sql).toContain("WHERE id=? AND tenant_id=? AND owner_id=?");
    expect(db.reads[0]?.values).toEqual(["conn_private", "tenant_1", "user_2"]);
    expect(db.scans).toBe(0);
    expect(db.writes).toBe(0);
  });

  it("revokes the current owner's unused connection and clears credentials without provider dispatch", async () => {
    const secret = "sandbox-connection-delete-test-secret";
    const token = await mintInternalToken(secret, "tenant_1");
    const db = new OwnedConnectionDeleteD1();
    const providerCalls: Request[] = [];
    const response = await app.fetch(new Request("https://sandbox/connections/conn_owned", {
      method: "DELETE",
      headers: {
        "x-naelao-tenant-id": "tenant_1",
        "x-naelao-user-id": "user_1",
        "x-naelao-role": "owner",
        "x-naelao-internal-token": token,
      },
    }), {
      PLATFORM_DB: db as unknown as D1Database,
      PLATFORM_SECRET: secret,
      AGENTPORT_WORKER: { fetch: async (request: Request) => { providerCalls.push(request); return new Response("{}", { status: 200 }); } } as unknown as Fetcher,
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ revoked: true, cleanup: "complete", credentialsRetainedForCleanup: false });
    expect(db.reads[0]).toMatchObject({
      sql: expect.stringContaining("WHERE id=? AND tenant_id=? AND owner_id=?"),
      values: ["conn_owned", "tenant_1", "user_1"],
    });
    expect(db.reads.some(read => read.sql.includes("FROM sandbox_computers") && read.sql.includes("WHERE connection_id=?"))).toBe(true);
    expect(db.reads.some(read => read.sql.includes("FROM sandbox_agentport_shares s JOIN sandbox_computers c"))).toBe(true);
    expect(db.writes.map(write => write.sql)).toEqual(expect.arrayContaining([
      expect.stringContaining("UPDATE sandbox_connections SET status='revoked'"),
      expect.stringContaining("UPDATE sandbox_connections SET credential_ciphertext=NULL,credential_iv=NULL"),
    ]));
    expect(db.writes.some(write => write.values.includes("tenant_1") && write.values.includes("conn_owned"))).toBe(true);
    expect(providerCalls).toHaveLength(0);
  });
});

describe("Sandboxes AgentPort share route", () => {
  it("denies a viewer before loading the computer or contacting AgentPort", async () => {
    const secret = "sandbox-agentport-share-test-secret";
    const token = await mintInternalToken(secret, "tenant_1");
    const db = new NoAccessD1();
    const response = await app.fetch(new Request("https://sandbox/computers/computer_1/agentport-share", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": "synthetic-agentport-share-1",
        "x-naelao-tenant-id": "tenant_1",
        "x-naelao-user-id": "user_1",
        "x-naelao-role": "viewer",
        "x-naelao-internal-token": token,
      },
      body: JSON.stringify({ capabilities: ["agent37.artifacts.read"] }),
    }), {
      PLATFORM_DB: db as unknown as D1Database,
      PLATFORM_SECRET: secret,
    });

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error_code: "forbidden" });
    expect(db.calls).toBe(0);
  });
});

describe("Sandboxes AgentPort revoke route", () => {
  it("denies a viewer before loading the computer or contacting AgentPort", async () => {
    const secret = "sandbox-agentport-revoke-test-secret";
    const token = await mintInternalToken(secret, "tenant_1");
    const db = new NoAccessD1();
    const response = await app.fetch(new Request("https://sandbox/computers/computer_1/agentport-revoke", {
      method: "POST",
      headers: {
        "idempotency-key": "synthetic-agentport-revoke-1",
        "x-naelao-tenant-id": "tenant_1",
        "x-naelao-user-id": "user_1",
        "x-naelao-role": "viewer",
        "x-naelao-internal-token": token,
      },
    }), {
      PLATFORM_DB: db as unknown as D1Database,
      PLATFORM_SECRET: secret,
    });

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error_code: "forbidden" });
    expect(db.calls).toBe(0);
  });
});

describe("Sandboxes billing reconciliation route", () => {
  it("denies ordinary members and rejects malformed input before ledger access", async () => {
    const secret = "sandbox-billing-route-test-secret";
    const token = await mintInternalToken(secret, "tenant_1");
    const db = new NoAccessD1();
    const env = { PLATFORM_DB: db as unknown as D1Database, PLATFORM_SECRET: secret };
    const request = (role: string) => app.fetch(new Request("https://sandbox/billing/reconcile", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-naelao-tenant-id": "tenant_1",
        "x-naelao-user-id": "user_1",
        "x-naelao-role": role,
        "x-naelao-internal-token": token,
      },
      body: "{",
    }), env);

    expect((await request("viewer")).status).toBe(403);
    expect((await request("admin")).status).toBe(400);
    expect(db.calls).toBe(0);
  });

  it("keeps synthetic statement replays tenant-scoped and records no charge or settlement", async () => {
    const secret = "sandbox-billing-route-test-secret";
    const tokenA = await mintInternalToken(secret, "tenant_1");
    const tokenB = await mintInternalToken(secret, "tenant_2");
    const db = new ReconciliationD1();
    const env = { PLATFORM_DB: db as unknown as D1Database, PLATFORM_SECRET: secret };
    const body = JSON.stringify({
      provider: "agent37", periodStart: "2026-11-01T00:00:00.000Z", periodEnd: "2026-12-01T00:00:00.000Z",
      statementRef: "invoice-2026-11", measuredMicros: 1_000_000, providerMicros: 1_050_000,
    });
    const request = (tenantId: string, token: string, input = body) => app.fetch(new Request("https://sandbox/billing/reconcile", {
      method: "POST",
      headers: {
        "content-type": "application/json", "x-naelao-tenant-id": tenantId, "x-naelao-user-id": "user_1",
        "x-naelao-role": "owner", "x-naelao-internal-token": token,
      },
      body: input,
    }), env);

    const first = await request("tenant_1", tokenA);
    const firstResult = await first.json() as { id: string; status: string; varianceMicros: number; replay: boolean; requiresManualReview: boolean; autoSettlement: boolean };
    expect(first.status).toBe(200);
    expect(firstResult).toMatchObject({ status: "variance", varianceMicros: 50_000, replay: false, requiresManualReview: true, autoSettlement: false });
    const replay = await request("tenant_1", tokenA);
    expect(replay.status).toBe(200);
    expect(await replay.json()).toMatchObject({ id: firstResult.id, status: "variance", varianceMicros: 50_000, replay: true, autoSettlement: false });

    const otherTenant = await request("tenant_2", tokenB);
    expect(otherTenant.status).toBe(200);
    expect(await otherTenant.json()).toMatchObject({ status: "variance", replay: false, autoSettlement: false });
    const changedAmount = await request("tenant_1", tokenA, JSON.stringify({
      provider: "agent37", periodStart: "2026-11-01T00:00:00.000Z", periodEnd: "2026-12-01T00:00:00.000Z",
      statementRef: "invoice-2026-11", measuredMicros: 1_000_000, providerMicros: 1_075_000,
    }));
    expect(changedAmount.status).toBe(409);
    expect(await changedAmount.json()).toMatchObject({ error_code: "sandbox_billing_statement_conflict" });
    expect(db.rows.size).toBe(2);
    expect(db.writes).toBe(4);
  });
});

// Both lifecycle actions are registered at runtime; the generated inventory represents
// their single registration statement as /computers/:id/${action}. Health is public.
const routerProtectedRoutes = [
  ["POST", "/ops/provider-cost-receipts"],
  ["GET", "/ops/provider-cost-receipts"],
  ["GET", "/providers"],
  ["GET", "/templates"],
  ["POST", "/operator/templates/node/v1/verify"],
  ["POST", "/operator/templates/node/v1/disable"],
  ["GET", "/connections"],
  ["POST", "/connections/connection-a/verify"],
  ["GET", "/connections/connection-a/usage"],
  ["POST", "/connections"],
  ["DELETE", "/connections/connection-a"],
  ["GET", "/usage"],
  ["POST", "/billing/reconcile"],
  ["POST", "/provider-deletions/operation-a/receipt"],
  ["POST", "/estimates"],
  ["POST", "/computers"],
  ["GET", "/computers"],
  ["GET", "/filesystems"],
  ["GET", "/computers/computer-a"],
  ["POST", "/computers/computer-a/start"],
  ["POST", "/computers/computer-a/sleep"],
  ["POST", "/computers/computer-a/operations/operation-a/reconcile"],
  ["POST", "/computers/computer-a/agentport-share"],
  ["POST", "/computers/computer-a/agentport-revoke"],
  ["POST", "/computers/computer-a/executions"],
  ["POST", "/computers/computer-a/executions/execution-a/reconcile"],
  ["POST", "/computers/computer-a/artifacts"],
  ["GET", "/computers/computer-a/artifact-transfers/transfer-a"],
  ["POST", "/computers/computer-a/artifact-transfers/transfer-a/reconcile"],
  ["POST", "/computers/computer-a/artifact-transfers/transfer-a/publish"],
  ["GET", "/operations/operation-a"],
  ["POST", "/computers/computer-a/sync"],
  ["GET", "/sandbox-workspace-blobs/blob-a"],
  ["DELETE", "/computers/computer-a"],
] as const;

const routerProofAbsenceAlreadyCovered = new Set([
  "GET /computers", "GET /computers/computer-a", "GET /connections", "GET /filesystems",
  "GET /providers", "GET /sandbox-workspace-blobs/blob-a", "GET /templates",
  "POST /operator/templates/node/v1/disable", "POST /operator/templates/node/v1/verify",
]);

describe("Sandboxes router authentication matrix", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each(routerProtectedRoutes)("%s %s denies wrong-tenant router proof and any previously untested missing proof", async (method, path) => {
    const secret = "synthetic-router-matrix-key";
    const foreignProof = await mintInternalToken(secret, "tenant-b");
    const db = new NoAccessD1();
    const dispatch = vi.fn(async () => {
      throw new Error("unexpected binding or fetch");
    });
    vi.stubGlobal("fetch", dispatch);
    const env = {
      PLATFORM_DB: db as unknown as D1Database,
      PLATFORM_SECRET: secret,
      AGENTS_WORKER: { fetch: dispatch } as unknown as Fetcher,
      AGENTPORT_WORKER: { fetch: dispatch } as unknown as Fetcher,
    };
    const tokens = routerProofAbsenceAlreadyCovered.has(`${method} ${path}`) ? [foreignProof] : [undefined, foreignProof];
    for (const token of tokens) {
      const headers = new Headers({
        "x-naelao-tenant-id": "tenant-a",
        "x-naelao-user-id": "owner-a",
        "x-naelao-role": "owner",
      });
      if (token) headers.set("x-naelao-internal-token", token);
      const response = await app.fetch(new Request(`https://sandbox.test${path}`, { method, headers }), env);
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ error_code: "forbidden" });
    }
    expect(db.calls).toBe(0);
    expect(dispatch).not.toHaveBeenCalled();
  });
});

describe("Sandboxes pre-dispatch validation", () => {
  afterEach(() => vi.unstubAllGlobals());

  const operator = {
    "x-runtime-operator-secret": "synthetic-runtime-operator",
    "x-runtime-operator-id": "operator-a",
    "x-sandbox-billing-operator-key": "synthetic-billing-operator",
    "x-sandbox-billing-operator-id": "operator-a",
  };
  const templateEvidence = JSON.stringify({
    digest: `sha256:${"a".repeat(64)}`,
    constraints: {
      provider: "agent37", region: "us", instanceType: "default", capabilities: ["exec", "files"],
      resources: [{ cpu: 2, memoryMiB: 4096, minDiskGiB: 2, maxDiskGiB: 12 }],
    },
    evidenceUrls: ["https://www.agent37.com/docs/agents-api/instances/create"],
    validUntil: new Date(Date.now() + 60_000).toISOString(),
  });
  const checks = [
    { method: "GET", path: "/ops/provider-cost-receipts", code: "provider_cost_import_unavailable", status: 503, noBilling: true },
    { method: "POST", path: "/ops/provider-cost-receipts", code: "provider_cost_import_unavailable", status: 503, noBilling: true },
    { method: "GET", path: "/ops/provider-cost-receipts", code: "provider_cost_summary_invalid" },
    { method: "POST", path: "/ops/provider-cost-receipts", code: "provider_cost_receipts_invalid", body: "{" },
    { method: "POST", path: "/ops/provider-cost-receipts", code: "provider_cost_receipts_invalid", body: "{}" },
    { method: "POST", path: "/operator/templates/node/v1/verify", code: "operator_identity_required", noOperator: true },
    { method: "POST", path: "/operator/templates/node/v1/disable", code: "operator_identity_required", noOperator: true },
    { method: "POST", path: "/operator/templates/node/v1/verify", code: "invalid_template_evidence", body: "{" },
    { method: "POST", path: "/operator/templates/node/v1/verify", code: "invalid_template_evidence", body: "{}" },
    { method: "POST", path: "/operator/templates/%21/v1/verify", code: "invalid_template_identity", body: templateEvidence },
    { method: "POST", path: "/operator/templates/%21/v1/disable", code: "invalid_template_identity" },
    { method: "POST", path: "/provider-deletions/not-an-id/receipt", code: "sandbox_provider_deletion_operation_unavailable", status: 404 },
    { method: "POST", path: `/provider-deletions/spdel_${"a".repeat(64)}/receipt`, code: "invalid_provider_deletion_receipt", body: "{" },
    { method: "POST", path: `/provider-deletions/spdel_${"a".repeat(64)}/receipt`, code: "invalid_provider_deletion_receipt", body: "{}" },
    { method: "POST", path: "/computers/computer-a/agentport-share", code: "idempotency_key_required", noKey: true },
    { method: "POST", path: "/computers/computer-a/agentport-share", code: "agentport_share_request_invalid", body: "{" },
    { method: "POST", path: "/computers/computer-a/agentport-share", code: "agentport_share_selection_invalid", body: '{"capabilities":[]}' },
    { method: "POST", path: "/computers/computer-a/agentport-revoke", code: "idempotency_key_required", noKey: true },
    { method: "POST", path: "/computers/computer-a/sleep", code: "idempotency_key_required", noKey: true },
    { method: "POST", path: "/computers/computer-a/artifacts", code: "idempotency_key_required", noKey: true },
    { method: "POST", path: "/computers/computer-a/executions", code: "idempotency_key_required", noKey: true },
    { method: "GET", path: "/sandbox-workspace-blobs/blob-a", code: "filesystem_bridge_unavailable", status: 503 },
    { method: "POST", path: "/connections", code: "idempotency_key_required", noKey: true },
    { method: "POST", path: "/connections", code: "invalid_connection_request", body: "{" },
    { method: "POST", path: "/connections", code: "unsupported_provider_connection", body: '{"provider":"unsupported"}' },
    { method: "POST", path: "/connections", code: "provider_credentials_required", body: '{"provider":"agent37"}' },
    { method: "POST", path: "/connections", code: "invalid_provider_credentials",
      body: '{"provider":"agent37","credentials":{"apiKey":"","instanceKey":"y"}}' },
    { method: "POST", path: "/connections", code: "invalid_provider_region",
      body: '{"provider":"agent37","region":"invalid region","credentials":{"apiKey":"fixture-api-key","instanceKey":"fixture-instance-key"}}' },
    { method: "POST", path: "/connections", code: "invalid_provider_endpoint",
      body: '{"provider":"opensandbox","credentials":{"baseUrl":"http://example.test","apiKey":"fixture-api-key","template":"fixture"}}' },
    { method: "POST", path: "/computers", code: "invalid_scope", body: '{"scope":[]}' },
    { method: "POST", path: "/computers", code: "request_too_large", status: 413, body: " ".repeat(32_769) },
    { method: "POST", path: "/computers", code: "invalid_resources", body: '{"scope":{},"resources":{"cpu":0}}' },
    { method: "POST", path: "/estimates", code: "invalid_estimate_request", body: "{" },
  ] satisfies Array<{ method: string; path: string; code: string; status?: number; body?: string; noBilling?: boolean;
                       noOperator?: boolean; noKey?: boolean }>;

  it.each(checks)("$method $path returns $code before database or provider access", async (test) => {
    const secret = "synthetic-validation-key";
    const db = new NoAccessD1();
    const dispatch = vi.fn(async () => {
      throw new Error("unexpected provider dispatch");
    });
    vi.stubGlobal("fetch", dispatch);
    const headers = new Headers({
      ...operator,
      "content-type": "application/json",
      "x-naelao-tenant-id": "tenant-a",
      "x-naelao-user-id": "owner-a",
      "x-naelao-role": "owner",
      "x-naelao-internal-token": await mintInternalToken(secret, "tenant-a"),
    });
    if (!test.noKey) headers.set("idempotency-key", "validation-key");
    if (test.noOperator) headers.delete("x-runtime-operator-id");
    const response = await app.fetch(new Request(`https://sandbox.test${test.path}`, {
      method: test.method, headers, ...(test.body === undefined ? {} : { body: test.body }),
    }), {
      PLATFORM_DB: db as unknown as D1Database,
      PLATFORM_SECRET: secret,
      SANDBOX_RUNTIME_OPERATOR_SECRET: "synthetic-runtime-operator",
      ...(test.noBilling ? {} : { SANDBOX_BILLING_OPERATOR_SECRET: "synthetic-billing-operator" }),
    });
    expect(response.status).toBe(test.status ?? 400);
    expect(await response.json()).toMatchObject({ error_code: test.code });
    expect(db.calls).toBe(0);
    expect(dispatch).not.toHaveBeenCalled();
  });
});

describe("Sandboxes operator template persistence branches", () => {
  const secret = "sandbox-template-persistence-secret";
  const operatorSecret = "synthetic-runtime-operator-secret";
  /** Records batched statements; can report no matched template row or fail the whole batch. */
  class ScriptedTemplateD1 {
    readonly batchCalls: Array<{ sql: string; values: unknown[] }> = [];
    constructor(private readonly mode: "missing" | "unavailable") {}
    prepare(sql: string) {
      let values: unknown[] = [];
      const statement = { sql, get values() { return values; }, bind(...bound: unknown[]) { values = bound; return statement; } };
      return statement;
    }
    async batch(statements: Array<{ sql: string; values: unknown[] }>) {
      for (const statement of statements) this.batchCalls.push({ sql: statement.sql, values: [...statement.values] });
      if (this.mode === "unavailable") throw new Error("simulated D1 unavailable");
      return statements.map(() => ({ success: true, meta: { changes: 0 } }));
    }
  }
  const send = async (db: ScriptedTemplateD1, action: "verify" | "disable", body?: string) => app.fetch(new Request(`https://sandbox/operator/templates/node/2026-11/${action}`, {
    method: "POST",
    headers: {
      "x-naelao-tenant-id": "tenant_1", "x-naelao-user-id": "user_1", "x-naelao-role": "member",
      "x-naelao-internal-token": await mintInternalToken(secret, "tenant_1"),
      "x-runtime-operator-secret": operatorSecret, "x-runtime-operator-id": "synthetic-operator",
      ...(body ? { "content-type": "application/json" } : {}),
    },
    ...(body ? { body } : {}),
  }), { PLATFORM_DB: db as never, PLATFORM_SECRET: secret, SANDBOX_RUNTIME_OPERATOR_SECRET: operatorSecret });
  const evidence = JSON.stringify({ digest: `sha256:${"a".repeat(64)}`, constraints: { provider: "agent37", region: "us", instanceType: "default",
    capabilities: ["exec", "files"], resources: [{ cpu: 2, memoryMiB: 4096, minDiskGiB: 2, maxDiskGiB: 12 }] },
    evidenceUrls: ["https://www.agent37.com/docs/agents-api/instances/create"], validUntil: new Date(Date.now() + 24 * 60 * 60_000).toISOString() });

  it("returns template_not_found when disable matches no enabled template version, without an audit row taking effect", async () => {
    const db = new ScriptedTemplateD1("missing");
    const response = await send(db, "disable");
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error_code: "template_not_found" });
    expect(db.batchCalls).toHaveLength(2);
    // The audit insert is conditional on a disabled row existing, so it cannot record a phantom disable.
    expect(db.batchCalls[1]?.sql).toContain("WHERE EXISTS (SELECT 1 FROM sandbox_template_versions WHERE template_id=? AND version=? AND status='disabled')");
  });

  it("returns template_audit_persistence_failed when the disable batch cannot be written", async () => {
    const db = new ScriptedTemplateD1("unavailable");
    const response = await send(db, "disable");
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ error_code: "template_audit_persistence_failed" });
  });

  it("returns template_verification_persistence_failed when the verified template and audit cannot be written together", async () => {
    const db = new ScriptedTemplateD1("unavailable");
    const response = await send(db, "verify", evidence);
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ error_code: "template_verification_persistence_failed" });
    expect(db.batchCalls.map(call => call.sql)).toEqual([
      expect.stringContaining("INSERT INTO sandbox_template_versions"),
      expect.stringContaining("INSERT INTO sandbox_template_audit"),
    ]);
  });
});

describe("Sandboxes provider cost receipt summary filters", () => {
  const secret = "sandbox-receipt-filter-secret";
  const operatorSecret = "synthetic-billing-operator-secret";
  const summarize = async (query: string) => {
    const db = new NoAccessD1();
    const response = await app.fetch(new Request(`https://sandbox/ops/provider-cost-receipts?${query}`, {
      headers: { "x-naelao-tenant-id": "tenant_1", "x-naelao-user-id": "user_1", "x-naelao-role": "owner",
        "x-naelao-internal-token": await mintInternalToken(secret, "tenant_1"), "x-sandbox-billing-operator-key": operatorSecret },
    }), { PLATFORM_DB: db as unknown as D1Database, PLATFORM_SECRET: secret, SANDBOX_BILLING_OPERATOR_SECRET: operatorSecret });
    return { response, db };
  };

  it.each([
    { name: "a missing provider", query: "periodStart=2026-11-01&periodEnd=2026-12-01" },
    { name: "a missing period start", query: "provider=agent37&periodEnd=2026-12-01" },
    { name: "a missing period end", query: "provider=agent37&periodStart=2026-11-01" },
    { name: "an unknown provider", query: "provider=unknown-cloud&periodStart=2026-11-01&periodEnd=2026-12-01" },
    { name: "an unparseable period start", query: "provider=agent37&periodStart=not-a-date&periodEnd=2026-12-01" },
    { name: "an over-long period value", query: `provider=agent37&periodStart=2026-11-01${"0".repeat(40)}&periodEnd=2026-12-01` },
    { name: "a period that ends before it starts", query: "provider=agent37&periodStart=2026-12-01&periodEnd=2026-11-01" },
    { name: "an empty period", query: "provider=agent37&periodStart=2026-11-01&periodEnd=2026-11-01" },
    { name: "a lower-case currency", query: "provider=agent37&periodStart=2026-11-01&periodEnd=2026-12-01&currency=usd" },
    { name: "a non-ISO currency", query: "provider=agent37&periodStart=2026-11-01&periodEnd=2026-12-01&currency=DOLLARS" },
  ])("rejects $name with provider_cost_summary_invalid before reading receipts", async ({ query }) => {
    const { response, db } = await summarize(query);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error_code: "provider_cost_summary_invalid" });
    expect(db.calls).toBe(0);
  });
});
