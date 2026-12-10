import { mintInternalToken, verifyInternalToken } from "@naelao/http";
import { describe, expect, it } from "vitest";
import app from "./index.js";

class FakeD1Statement {
  private values: unknown[] = [];
  constructor(
    private readonly sql: string,
    private readonly db: FakeD1
  ) {}
  bind(...values: unknown[]) {
    this.values = values;
    return this;
  }
  async first<T>() {
    return this.db.first<T>(this.sql, this.values);
  }
  async all<T>() {
    return this.db.all<T>(this.sql, this.values);
  }
  async run() {
    return this.db.run(this.sql, this.values);
  }
}
class FakeD1 {
  operations = new Map<
    string,
    { payload_hash: string; result_json: string | null }
  >();
  filesystems = new Map<string, Record<string, unknown>>();
  filesystemRows: Record<string, unknown>[] = [];
  connectionRows: Record<string, unknown>[] = [];
  templateRows: Record<string, unknown>[] = [];
  computerRows: Record<string, unknown>[] = [];
  artifactTransferRows: Record<string, unknown>[] = [];
  computers = new Map<string, Record<string, unknown>>();
  deletionOperation: Record<string, unknown> | null = null;
  manualDeletionReceipt: Record<string, unknown> | null = null;
  writes: Array<{ sql: string; values: unknown[] }> = [];
  reads: Array<{ sql: string; values: unknown[] }> = [];
  computerReads: Array<{ sql: string; values: unknown[] }> = [];
  artifactTransferReads: Array<{ sql: string; values: unknown[] }> = [];
  prepare(sql: string) {
    return new FakeD1Statement(sql, this);
  }
  async first<T>(sql: string, values: unknown[]): Promise<T | null> {
    if (sql.includes("FROM sandbox_artifact_transfers a") && sql.includes("JOIN sandbox_computers c")) {
      this.artifactTransferReads.push({ sql, values });
      const transfer = this.artifactTransferRows.find(candidate => candidate.id === values[0]
        && candidate.tenant_id === values[1] && candidate.owner_id === values[2] && candidate.computer_id === values[3]);
      const computer = this.computerRows.find(candidate => candidate.id === values[3]
        && candidate.tenant_id === values[1] && candidate.owner_id === values[2]
        && candidate.deleted_at == null && candidate.erased !== true);
      return (transfer && computer ? { ...transfer } : null) as T | null;
    }
    if (sql.includes("FROM sandbox_computers c") && sql.includes("WHERE id=? AND tenant_id=? AND owner_id=?")) {
      this.computerReads.push({ sql, values });
      const row = this.computerRows.find(candidate => candidate.id === values[0]
        && candidate.tenant_id === values[1] && candidate.owner_id === values[2]
        && candidate.deleted_at == null && candidate.erased !== true);
      return (row ? { ...row } : null) as T | null;
    }
    if (sql.includes("FROM sandbox_provider_deletion_manual_receipts"))
      return (this.manualDeletionReceipt?.operation_id === values[0] &&
        this.manualDeletionReceipt?.tenant_id === values[1] ? this.manualDeletionReceipt : null) as T | null;
    if (sql.includes("FROM sandbox_provider_deletion_operations o"))
      return (sql.includes("WHERE o.id=? AND o.tenant_id=?") && this.deletionOperation?.id === values[0] &&
        this.deletionOperation?.tenant_id === values[1] ? this.deletionOperation : null) as T | null;
    if (sql.includes("AS project_erased"))
      return { project_erased: 0, tenant_erased: 0 } as T;
    if (
      sql.includes("FROM sandbox_operations") &&
      sql.includes("idempotency_key")
    )
      return (this.operations.get(`${values[0]}:${values[1]}`) ??
        null) as T | null;
    if (sql.includes("FROM usage_events")) {
      this.reads.push({ sql, values });
      return { event_count: 0, credits: 0, cost_credits: 0, unpriced_event_count: 0 } as T;
    }
    if (sql.includes("FROM sandbox_filesystems") && sql.includes("WHERE id=?"))
      return (this.filesystems.get(String(values[0])) ?? null) as T | null;
    if (sql.includes("FROM spaces")) return null;
    return null;
  }
  async all<T>(sql: string, values: unknown[]) {
    this.reads.push({ sql, values });
    if (sql.includes("FROM sandbox_template_versions")) {
      const results = this.templateRows
        .filter(row => row.status === "verified")
        .map(({ status: _status, ...row }) => ({ ...row, status: "verified" }));
      return { results: results as T[], success: true, meta: { changes: 0 } };
    }
    if (sql.includes("FROM sandbox_connections")) {
      const results = this.connectionRows
        .filter(row => row.tenant_id === values[0] && row.owner_id === values[1] && row.status !== "revoked")
        .map(({ tenant_id: _tenantId, owner_id: _ownerId, ...row }) => ({ ...row }));
      return { results: results as T[], success: true, meta: { changes: 0 } };
    }
    if (sql.includes("FROM sandbox_computers c WHERE tenant_id=? AND owner_id=?")) {
      const results = this.computerRows
        .filter(row => row.tenant_id === values[0] && row.owner_id === values[1]
          && row.deleted_at == null && row.erased !== true)
        .map(row => ({ ...row, agentport_link_status: null, agentport_capabilities_json: null,
          active_operation_type: null, active_operation_status: null }));
      return { results: results as T[], success: true, meta: { changes: 0 } };
    }
    if (sql.includes("FROM sandbox_filesystems f")) {
      const results = this.filesystemRows
        .filter(row => row.tenant_id === values[0] && row.owner_id === values[1]
          && row.status !== "retired" && row.erased !== true)
        .map(({ tenant_id: _tenantId, owner_id: _ownerId, erased: _erased, ...row }) => row);
      return { results: results as T[], success: true, meta: { changes: 0 } };
    }
    return { results: [] as T[], success: true, meta: { changes: 0 } };
  }
  async run(sql: string, values: unknown[]) {
    this.writes.push({ sql, values });
    if (sql.includes("INSERT OR IGNORE INTO sandbox_provider_deletion_manual_receipts")) {
      if (!this.manualDeletionReceipt) {
        this.manualDeletionReceipt = {
          operation_id: values[0], tenant_id: values[1], evidence_ref_hash: values[2],
          operator_id_hash: values[3], observed_at: values[4], recorded_at: values[5],
        };
        return { success: true, meta: { changes: 1 } };
      }
      return { success: true, meta: { changes: 0 } };
    }
    if (sql.includes("UPDATE sandbox_provider_deletion_operations SET status='confirmed_deleted'")) {
      if (this.deletionOperation) this.deletionOperation.status = "confirmed_deleted";
    }
    if (sql.includes("INSERT INTO sandbox_computers"))
      this.computers.set(String(values[0]), { id: values[0] });
    if (sql.includes("INSERT INTO sandbox_filesystems"))
      this.filesystems.set(String(values[0]), {
        id: values[0],
        tenant_id: values[1],
        owner_id: values[2],
        space_id: values[3],
        project_id: values[4],
        branch: values[5],
      });
    if (sql.includes("INSERT INTO sandbox_operations"))
      this.operations.set(`${values[1]}:${values[4]}`, {
        payload_hash: String(values[5]),
        result_json: String(values[8]),
      });
    return { success: true, meta: { changes: 1 } };
  }
  async batch(statements: FakeD1Statement[]) {
    for (const statement of statements) await statement.run();
    return statements.map(() => ({ success: true, meta: { changes: 1 } }));
  }
}

describe("sandbox control plane boundary", () => {
  it("rejects requests without an internal router signature", async () => {
    const response = await app.fetch(
      new Request("http://sandbox/computers", {
        method: "GET",
        headers: { "x-naelao-tenant-id": "tenant", "x-naelao-user-id": "user" },
      }),
      { PLATFORM_DB: {} as D1Database, PLATFORM_SECRET: "test-secret" }
    );
    expect(response.status).toBe(403);
  });

  it("rejects missing idempotency keys and malformed create JSON before D1 access", async () => {
    const secret = "sandbox-test-platform-secret";
    const token = await mintInternalToken(secret, "tenant_1");
    let dbCalls = 0;
    const db = { prepare: () => { dbCalls += 1; throw new Error("unexpected_database_access"); } } as unknown as D1Database;
    const env = { PLATFORM_DB: db, PLATFORM_SECRET: secret };
    const send = (body: string, withKey: boolean) => app.fetch(new Request("http://sandbox/computers", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-naelao-tenant-id": "tenant_1",
        "x-naelao-user-id": "user_1",
        "x-naelao-role": "owner",
        "x-naelao-internal-token": token,
        ...(withKey ? { "idempotency-key": "synthetic-create-input" } : {}),
      },
      body,
    }), env);

    const missingKey = await send(JSON.stringify({ scope: {} }), false);
    expect(missingKey.status).toBe(400);
    expect(await missingKey.json()).toMatchObject({ error_code: "idempotency_key_required" });
    expect(dbCalls).toBe(0);

    const malformed = await send("{", true);
    expect(malformed.status).toBe(400);
    expect(await malformed.json()).toMatchObject({ error_code: "invalid_json" });
    expect(dbCalls).toBe(0);
  });

  it("stores only a scoped config and replays identical creates idempotently", async () => {
    const secret = "sandbox-test-platform-secret";
    const token = await mintInternalToken(secret, "tenant_1");
    const db = new FakeD1();
    const env = {
      PLATFORM_DB: db as unknown as D1Database,
      PLATFORM_SECRET: secret,
    };
    const body = JSON.stringify({
      scope: {},
      templateId: "node",
      templateVersion: "1",
      filesystemId: "fs_1",
      resources: { cpu: 1, memoryMiB: 1024, diskGiB: 10 },
    });
    const request = (role = "owner", requestBody = body) =>
      app.fetch(
        new Request("http://sandbox/computers", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "idempotency-key": "create-1",
            "x-naelao-tenant-id": "tenant_1",
            "x-naelao-user-id": "user_1",
            "x-naelao-role": role,
            "x-naelao-internal-token": token,
          },
          body: requestBody,
        }),
        env
      );
    expect((await request("viewer")).status).toBe(403);
    expect(db.writes).toHaveLength(0);
    const first = await request();
    const second = await request();
    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    const writes = structuredClone(db.writes);
    const conflict = await request("owner", JSON.stringify({ ...JSON.parse(body), resources: { cpu: 2, memoryMiB: 1024, diskGiB: 10 } }));
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({ error_code: "idempotency_conflict" });
    expect(db.writes).toEqual(writes);
    expect(db.computers.size).toBe(1);
    expect(
      ((await first.json()) as { computer: { state: string } }).computer.state
    ).toBe("configured");
  });

  it("persists the same customer ownership it returns for a connected computer", async () => {
    const secret = "synthetic-computer-ownership";
    const db = new FakeD1();
    const originalFirst = db.first.bind(db);
    db.first = async <T>(sql: string, values: unknown[]) => {
      if (sql.includes("FROM sandbox_connections") && sql.includes("provider='agent37'")) {
        expect(sql).toContain("id=? AND tenant_id=? AND owner_id=?");
        expect(values).toEqual(["connection-a", "tenant_1", "user_1"]);
        return { id: "connection-a" } as T;
      }
      return originalFirst<T>(sql, values);
    };
    const response = await app.fetch(new Request("http://sandbox/computers", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "customer-owned-create",
        "x-naelao-tenant-id": "tenant_1", "x-naelao-user-id": "user_1", "x-naelao-role": "owner",
        "x-naelao-internal-token": await mintInternalToken(secret, "tenant_1") },
      body: JSON.stringify({ scope: {}, templateId: "node", templateVersion: "1", filesystemId: "fs_owned",
        resources: { cpu: 1, memoryMiB: 1024, diskGiB: 10 }, provider: "agent37", connectionId: "connection-a" }),
    }), { PLATFORM_SECRET: secret, PLATFORM_DB: db as unknown as D1Database });
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ computer: { ownership: "customer_owned", providerPreference: "agent37", state: "configured" } });
    const write = db.writes.find(entry => entry.sql.includes("INSERT INTO sandbox_computers"));
    expect(write?.values[8]).toBe("customer_owned");
    expect(write?.values.at(-1)).toBe("connection-a");
  });

  it("exposes settled runtime credits only to owners/admins and labels them as Naelao credits", async () => {
    const secret = "sandbox-test-platform-secret";
    const token = await mintInternalToken(secret, "tenant_1");
    const db = new FakeD1();
    const env = { PLATFORM_DB: db as unknown as D1Database, PLATFORM_SECRET: secret };
    const send = (role: string) => app.fetch(new Request("http://sandbox/usage?days=30&spaceId=space_1&projectId=project_1", {
      headers: {
        "x-naelao-tenant-id": "tenant_1", "x-naelao-user-id": "user_1", "x-naelao-role": role,
        "x-naelao-internal-token": token,
      },
    }), env);

    expect((await send("member")).status).toBe(403);
    expect(db.reads).toHaveLength(0);
    const accepted = await send("owner");
    expect(accepted.status).toBe(200);
    const body = await accepted.json();
    expect(body).toMatchObject({
      days: 30, spaceId: "space_1", projectId: "project_1", provenance: "naelao_credit_ledger", unit: "credits",
      credits: 0, eventCount: 0,
    });
    expect(JSON.stringify(body)).toContain("not provider cost");

    const admin = await send("admin");
    expect(admin.status).toBe(200);
    expect(await admin.json()).toMatchObject({ provenance: "naelao_credit_ledger", unit: "credits", credits: 0 });
    expect(db.reads).toHaveLength(4);
    for (const read of db.reads) {
      expect(read.sql).toContain("org_id=?");
      expect(read.values).toEqual(["tenant_1", "-30 days", "space_1", "project_1"]);
    }
  });

  it("maps invalid usage windows before D1 and reports an unavailable ledger without estimates", async () => {
    const secret = "sandbox-test-platform-secret";
    const token = await mintInternalToken(secret, "tenant_1");
    let dbCalls = 0;
    const db = { prepare: () => { dbCalls += 1; throw new Error("synthetic_d1_unavailable"); } } as unknown as D1Database;
    const env = { PLATFORM_DB: db, PLATFORM_SECRET: secret };
    const send = (days: number) => app.fetch(new Request(`http://sandbox/usage?days=${days}`, {
      headers: {
        "x-naelao-tenant-id": "tenant_1",
        "x-naelao-user-id": "user_1",
        "x-naelao-role": "owner",
        "x-naelao-internal-token": token,
      },
    }), env);

    const invalid = await send(365);
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({ error_code: "sandbox_runtime_usage_invalid", message: "sandbox_runtime_usage_invalid" });
    expect(dbCalls).toBe(0);

    const unavailable = await send(30);
    expect(unavailable.status).toBe(503);
    const body = await unavailable.json() as Record<string, unknown>;
    expect(body).toMatchObject({ error_code: "sandbox_runtime_usage_unavailable", message: "sandbox_runtime_usage_unavailable" });
    expect(body).not.toHaveProperty("credits");
    expect(body).not.toHaveProperty("allowance");
    expect(dbCalls).toBe(1);
  });

  it("lists active connections only for the authenticated tenant and owner", async () => {
    const secret = "sandbox-test-platform-secret";
    const token = await mintInternalToken(secret, "tenant_1");
    const db = new FakeD1();
    const connection = (id: string, tenant_id: string, owner_id: string, status = "active") => ({
      id, provider: "cloudflare", ownership: "naelao_managed", status, region: "weur",
      capabilities_json: '["browser"]', last_verified_at: null, control_plane_verified_at: null,
      credential_check_status: "verified", credential_check_error_code: null,
      created_at: "2026-12-09T00:00:00.000Z", updated_at: "2026-12-09T00:00:00.000Z", tenant_id, owner_id,
    });
    db.connectionRows = [
      connection("conn_owned", "tenant_1", "user_1"),
      connection("conn_other_tenant", "tenant_2", "user_1"),
      connection("conn_other_owner", "tenant_1", "user_2"),
      connection("conn_revoked", "tenant_1", "user_1", "revoked"),
    ];
    const env = { PLATFORM_DB: db as unknown as D1Database, PLATFORM_SECRET: secret };
    const request = (withToken: boolean) => app.fetch(new Request("http://sandbox/connections", {
      headers: {
        "x-naelao-tenant-id": "tenant_1", "x-naelao-user-id": "user_1", "x-naelao-role": "owner",
        ...(withToken ? { "x-naelao-internal-token": token } : {}),
      },
    }), env);

    expect((await request(false)).status).toBe(403);
    expect(db.reads).toHaveLength(0);
    const response = await request(true);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ connections: [{
      id: "conn_owned", provider: "cloudflare", ownership: "naelao_managed", status: "active", region: "weur",
      capabilities: ["browser"], lastVerifiedAt: null, controlPlaneVerifiedAt: null,
      credentialCheckStatus: "verified", credentialCheckErrorCode: null,
      createdAt: "2026-12-09T00:00:00.000Z", updatedAt: "2026-12-09T00:00:00.000Z",
    }] });
    expect(db.reads).toHaveLength(1);
    expect(db.reads[0]?.sql).toContain("FROM sandbox_connections WHERE tenant_id=? AND owner_id=? AND status!='revoked'");
    expect(db.reads[0]?.values).toEqual(["tenant_1", "user_1"]);
  });

  it("lists only verified templates and marks expired catalog entries honestly", async () => {
    const secret = "sandbox-test-platform-secret";
    const token = await mintInternalToken(secret, "tenant_1");
    const db = new FakeD1();
    const template = (template_id: string, version: string, status: string, valid_until: string) => ({
      template_id, version, status, valid_until, digest: `${template_id}-${version}`,
      provider_constraints_json: '["agent37"]', capabilities_json: '["node"]',
    });
    db.templateRows = [
      template("node", "3", "verified", "2030-01-01T00:00:00.000Z"),
      template("python", "2", "verified", "2020-01-01T00:00:00.000Z"),
      template("unverified", "1", "pending", "2030-01-01T00:00:00.000Z"),
    ];
    const env = { PLATFORM_DB: db as unknown as D1Database, PLATFORM_SECRET: secret, AGENT37_RUNTIME_ENABLED: "false" };
    const request = (withToken: boolean) => app.fetch(new Request("http://sandbox/templates", {
      headers: {
        "x-naelao-tenant-id": "tenant_1", "x-naelao-user-id": "user_1", "x-naelao-role": "owner",
        ...(withToken ? { "x-naelao-internal-token": token } : {}),
      },
    }), env);

    expect((await request(false)).status).toBe(403);
    expect(db.reads).toHaveLength(0);
    const response = await request(true);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      templates: [
        { id: "node", version: "3", digest: "node-3", constraints: ["agent37"], capabilities: ["node"], verified: true, availability: "operator_verified", validUntil: "2030-01-01T00:00:00.000Z" },
        { id: "python", version: "2", digest: "python-2", constraints: ["agent37"], capabilities: ["node"], verified: true, availability: "expired", validUntil: "2020-01-01T00:00:00.000Z" },
      ],
      rolloutEnabled: false,
    });
    expect(db.reads).toHaveLength(1);
    expect(db.reads[0]?.sql).toContain("FROM sandbox_template_versions WHERE status='verified'");
  });

  it("lists only active filesystems for the authenticated tenant and owner", async () => {
    const secret = "sandbox-test-platform-secret";
    const token = await mintInternalToken(secret, "tenant_1");
    const db = new FakeD1();
    db.filesystemRows = [
      { id: "fs_owned", tenant_id: "tenant_1", owner_id: "user_1", status: "active", space_id: "space_1", project_id: "project_1", branch: "main", mode: "snapshot_diff", consistency: "file_cas" },
      { id: "fs_other_tenant", tenant_id: "tenant_2", owner_id: "user_1", status: "active", space_id: "space_2", project_id: "project_2", branch: "main", mode: "snapshot_diff", consistency: "file_cas" },
      { id: "fs_other_owner", tenant_id: "tenant_1", owner_id: "user_2", status: "active", space_id: "space_1", project_id: "project_2", branch: "main", mode: "snapshot_diff", consistency: "file_cas" },
      { id: "fs_retired", tenant_id: "tenant_1", owner_id: "user_1", status: "retired", space_id: "space_1", project_id: "project_3", branch: "main", mode: "snapshot_diff", consistency: "file_cas" },
      { id: "fs_erased", tenant_id: "tenant_1", owner_id: "user_1", status: "active", erased: true, space_id: "space_1", project_id: "project_4", branch: "main", mode: "snapshot_diff", consistency: "file_cas" },
    ];
    const env = { PLATFORM_DB: db as unknown as D1Database, PLATFORM_SECRET: secret };

    const denied = await app.fetch(new Request("http://sandbox/filesystems", {
      headers: { "x-naelao-tenant-id": "tenant_1", "x-naelao-user-id": "user_1", "x-naelao-role": "owner" },
    }), env);
    expect(denied.status).toBe(403);
    expect(db.reads).toHaveLength(0);

    const response = await app.fetch(new Request("http://sandbox/filesystems", {
      headers: {
        "x-naelao-tenant-id": "tenant_1", "x-naelao-user-id": "user_1", "x-naelao-role": "owner",
        "x-naelao-internal-token": token,
      },
    }), env);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      filesystems: [{ id: "fs_owned", space_id: "space_1", project_id: "project_1", branch: "main", mode: "snapshot_diff", consistency: "file_cas", status: "active" }],
      dataPlane: "r2_publication_bridge_unavailable",
    });
    expect(db.reads).toHaveLength(1);
    expect(db.reads[0]?.sql).toContain("WHERE tenant_id=? AND owner_id=? AND status!='retired'");
    expect(db.reads[0]?.sql).toContain("workspace_erasure_tombstones");
    expect(db.reads[0]?.values).toEqual(["tenant_1", "user_1"]);
  });

  it("returns a computer only to its current tenant owner and hides deleted or erased rows", async () => {
    const secret = "sandbox-test-platform-secret";
    const token = await mintInternalToken(secret, "tenant_1");
    const db = new FakeD1();
    const row = (id: string, tenant_id: string, owner_id: string, flags: Record<string, unknown> = {}) => ({
      id, tenant_id, owner_id, space_id: "space_1", project_id: "project_1", branch: "main",
      template_id: "node", template_version: "1", ownership: "naelao_managed", filesystem_id: "fs_1",
      filesystem_mode: "snapshot_diff", provider_preference: "auto", state: "configured",
      resources_json: JSON.stringify({ cpu: 1, memoryMiB: 1024, diskGiB: 10 }), idle_timeout_seconds: 900,
      allocation_generation: 0, ...flags,
    });
    db.computerRows = [
      row("cmp_owned", "tenant_1", "user_1"),
      row("cmp_other_tenant", "tenant_2", "user_1"),
      row("cmp_other_owner", "tenant_1", "user_2"),
      row("cmp_deleted", "tenant_1", "user_1", { deleted_at: "2026-01-01T00:00:00.000Z" }),
      row("cmp_erased", "tenant_1", "user_1", { erased: true }),
    ];
    const env = { PLATFORM_DB: db as unknown as D1Database, PLATFORM_SECRET: secret };
    const send = (id: string, userId = "user_1", withToken = true) => app.fetch(new Request(`http://sandbox/computers/${id}`, {
      headers: {
        "x-naelao-tenant-id": "tenant_1", "x-naelao-user-id": userId, "x-naelao-role": "owner",
        ...(withToken ? { "x-naelao-internal-token": token } : {}),
      },
    }), env);

    expect((await send("cmp_owned", "user_1", false)).status).toBe(403);
    expect(db.computerReads).toHaveLength(0);
    const accepted = await send("cmp_owned");
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toMatchObject({ computer: { id: "cmp_owned", scope: { tenantId: "tenant_1", ownerId: "user_1" } } });
    for (const id of ["cmp_other_tenant", "cmp_deleted", "cmp_erased"]) expect((await send(id)).status).toBe(404);
    expect((await send("cmp_owned", "user_2")).status).toBe(404);
    expect(db.computerReads).toHaveLength(5);
    expect(db.computerReads.every(read => read.sql.includes("workspace_erasure_tombstones"))).toBe(true);
    expect(db.computerReads.every(read => read.values[1] === "tenant_1")).toBe(true);
    expect(db.computerReads.map(read => read.values)).toEqual([
      ["cmp_owned", "tenant_1", "user_1"],
      ["cmp_other_tenant", "tenant_1", "user_1"],
      ["cmp_deleted", "tenant_1", "user_1"],
      ["cmp_erased", "tenant_1", "user_1"],
      ["cmp_owned", "tenant_1", "user_2"],
    ]);
  });

  it("lists only non-deleted computers scoped to the authenticated tenant and owner", async () => {
    const secret = "sandbox-test-platform-secret";
    const token = await mintInternalToken(secret, "tenant_1");
    const db = new FakeD1();
    const computer = (id: string, tenant_id: string, owner_id: string, flags: Record<string, unknown> = {}) => ({
      id, tenant_id, owner_id, space_id: "space_1", project_id: "project_1", branch: "main",
      template_id: "node", template_version: "1", ownership: "naelao_managed", filesystem_id: "fs_1",
      filesystem_mode: "snapshot_diff", provider_preference: "auto", state: "configured",
      resources_json: JSON.stringify({ cpu: 1, memoryMiB: 1024, diskGiB: 10 }), idle_timeout_seconds: 900,
      allocation_generation: 0, ...flags,
    });
    db.computerRows = [
      computer("cmp_owned", "tenant_1", "user_1"),
      computer("cmp_other_tenant", "tenant_2", "user_1"),
      computer("cmp_other_owner", "tenant_1", "user_2"),
      computer("cmp_deleted", "tenant_1", "user_1", { deleted_at: "2026-01-01T00:00:00.000Z" }),
      computer("cmp_erased", "tenant_1", "user_1", { erased: true }),
    ];
    const env = { PLATFORM_DB: db as unknown as D1Database, PLATFORM_SECRET: secret };
    const request = (withToken: boolean) => app.fetch(new Request("http://sandbox/computers", {
      headers: {
        "x-naelao-tenant-id": "tenant_1", "x-naelao-user-id": "user_1", "x-naelao-role": "owner",
        ...(withToken ? { "x-naelao-internal-token": token } : {}),
      },
    }), env);

    expect((await request(false)).status).toBe(403);
    expect(db.reads).toHaveLength(0);
    const response = await request(true);
    expect(response.status).toBe(200);
    const body = await response.json() as { computers: Array<{ id: string; scope: { tenantId: string; ownerId: string } }> };
    expect(body.computers).toHaveLength(1);
    expect(body.computers[0]).toMatchObject({ id: "cmp_owned", scope: { tenantId: "tenant_1", ownerId: "user_1" } });
    expect(db.reads).toHaveLength(1);
    expect(db.reads[0]?.sql).toContain("FROM sandbox_computers c WHERE tenant_id=? AND owner_id=? AND deleted_at IS NULL");
    expect(db.reads[0]?.sql).toContain("workspace_erasure_tombstones");
    expect(db.reads[0]?.values).toEqual(["tenant_1", "user_1"]);
  });

  it("reads an artifact transfer only through its live computer and matching tenant and owner", async () => {
    const secret = "sandbox-test-platform-secret";
    const token = await mintInternalToken(secret, "tenant_1");
    const otherTenantToken = await mintInternalToken(secret, "tenant_2");
    const db = new FakeD1();
    const computer = (id: string, tenant_id: string, owner_id: string, flags: Record<string, unknown> = {}) => ({
      id, tenant_id, owner_id, space_id: "space_1", project_id: "project_1", deleted_at: null, ...flags,
    });
    db.computerRows = [
      computer("cmp_owned", "tenant_1", "user_1"),
      computer("cmp_other_tenant", "tenant_2", "user_1"),
      computer("cmp_other_owner", "tenant_1", "user_2"),
      computer("cmp_deleted", "tenant_1", "user_1", { deleted_at: "2026-01-01T00:00:00.000Z" }),
      computer("cmp_erased", "tenant_1", "user_1", { erased: true }),
    ];
    const receipt = { status: "staged", sourceHash: "a".repeat(64), fileCount: 1 };
    db.artifactTransferRows = [
      { id: "xfer_owned", tenant_id: "tenant_1", owner_id: "user_1", computer_id: "cmp_owned", status: "staged", direction: "stage_output",
        receipt_json: JSON.stringify(receipt), error_code: null, created_at: "2026-12-09T00:00:00.000Z", updated_at: "2026-12-09T00:01:00.000Z" },
      { id: "xfer_other_tenant", tenant_id: "tenant_2", owner_id: "user_1", computer_id: "cmp_other_tenant", status: "staged", direction: "stage_output" },
      { id: "xfer_other_owner", tenant_id: "tenant_1", owner_id: "user_2", computer_id: "cmp_other_owner", status: "staged", direction: "stage_output" },
      { id: "xfer_deleted", tenant_id: "tenant_1", owner_id: "user_1", computer_id: "cmp_deleted", status: "staged", direction: "stage_output" },
      { id: "xfer_erased", tenant_id: "tenant_1", owner_id: "user_1", computer_id: "cmp_erased", status: "staged", direction: "stage_output" },
    ];
    const env = { PLATFORM_DB: db as unknown as D1Database, PLATFORM_SECRET: secret };
    const request = (computerId: string, transferId: string, tenantId: string, userId: string, internalToken: string | null) => app.fetch(
      new Request(`http://sandbox/computers/${computerId}/artifact-transfers/${transferId}`, {
        headers: {
          "x-naelao-tenant-id": tenantId,
          "x-naelao-user-id": userId,
          "x-naelao-role": "owner",
          ...(internalToken ? { "x-naelao-internal-token": internalToken } : {}),
        },
      }), env,
    );

    expect((await request("cmp_owned", "xfer_owned", "tenant_1", "user_1", null)).status).toBe(403);
    expect(db.artifactTransferReads).toHaveLength(0);
    const accepted = await request("cmp_owned", "xfer_owned", "tenant_1", "user_1", token);
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toMatchObject({ transfer: { id: "xfer_owned", status: "staged", direction: "stage_output", receipt } });

    for (const [computerId, transferId, tenantId, userId, routeToken] of [
      ["cmp_owned", "xfer_owned", "tenant_2", "user_1", otherTenantToken],
      ["cmp_owned", "xfer_owned", "tenant_1", "user_2", token],
      ["cmp_other_tenant", "xfer_other_tenant", "tenant_1", "user_1", token],
      ["cmp_other_owner", "xfer_other_owner", "tenant_1", "user_1", token],
      ["cmp_deleted", "xfer_deleted", "tenant_1", "user_1", token],
      ["cmp_erased", "xfer_erased", "tenant_1", "user_1", token],
      ["cmp_unrelated", "xfer_owned", "tenant_1", "user_1", token],
    ] as const) {
      expect((await request(computerId, transferId, tenantId, userId, routeToken)).status).toBe(404);
    }
    expect(db.artifactTransferReads).toHaveLength(8);
    expect(db.artifactTransferReads.every(read => read.sql.includes("workspace_erasure_tombstones"))).toBe(true);
    expect(db.artifactTransferReads.every(read => read.sql.includes("a.tenant_id=? AND a.owner_id=? AND a.computer_id=?"))).toBe(true);
    expect(db.artifactTransferReads[0]?.values).toEqual(["xfer_owned", "tenant_1", "user_1", "cmp_owned"]);
  });

  it("proxies workspace blob reads through the authenticated Agents binding without caching", async () => {
    const secret = "sandbox-test-platform-secret";
    const token = await mintInternalToken(secret, "tenant_1");
    const calls: Request[] = [];
    const bytes = new TextEncoder().encode("synthetic workspace blob");
    const env = {
      PLATFORM_SECRET: secret,
      AGENTS_WORKER: {
        async fetch(request: Request) {
          calls.push(request);
          return new Response(bytes, { status: 200, headers: {
            "content-type": "application/octet-stream",
            "content-length": String(bytes.byteLength),
            "x-content-sha256": "b".repeat(64),
          } });
        },
      } as unknown as Fetcher,
    };
    const send = (withToken: boolean, withAgents = true) => app.fetch(new Request("http://sandbox/sandbox-workspace-blobs/blob%2Fid", {
      headers: {
        "x-naelao-tenant-id": "tenant_1",
        "x-naelao-user-id": "user_1",
        "x-naelao-role": "owner",
        ...(withToken ? { "x-naelao-internal-token": token } : {}),
      },
    }), withAgents ? env : { PLATFORM_SECRET: secret });

    expect((await send(false)).status).toBe(403);
    expect(calls).toHaveLength(0);
    const response = await send(true);
    expect(response.status).toBe(200);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
    expect(response.headers.get("content-type")).toBe("application/octet-stream");
    expect(response.headers.get("content-length")).toBe(String(bytes.byteLength));
    expect(response.headers.get("x-content-sha256")).toBe("b".repeat(64));
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("http://agents-worker/internal/sandbox-workspaces/blobs/blob%2Fid");
    expect(calls[0]?.headers.get("x-naelao-tenant-id")).toBe("tenant_1");
    expect(calls[0]?.headers.get("x-naelao-user-id")).toBe("user_1");
    expect(await verifyInternalToken(calls[0]?.headers.get("x-naelao-internal-token") ?? undefined, "tenant_1", secret)).toBe(true);

    const unavailable = await send(true, false);
    expect(unavailable.status).toBe(503);
    expect(calls).toHaveLength(1);
  });

  it("limits manual provider deletion evidence to owners and admins and stores a hashed receipt", async () => {
    const secret = "sandbox-test-platform-secret";
    const token = await mintInternalToken(secret, "tenant_1");
    const operationId = `spdel_${"a".repeat(64)}`;
    const db = new FakeD1();
    db.deletionOperation = {
      id: operationId, tenant_id: "tenant_1", status: "indeterminate", external_id: "provider-resource",
      computer_id: "computer_1", allocation_id: "allocation_1", generation: 1,
      space_id: "space_1", project_id: "project_1", connection_id: "connection_1", filesystem_id: "filesystem_1",
    };
    const env = { PLATFORM_DB: db as unknown as D1Database, PLATFORM_SECRET: secret };
    const observedAt = new Date(Date.now() - 1000).toISOString();
    const send = async (role: string, tenant = "tenant_1", evidenceRef = "provider-ticket-9031") => app.fetch(new Request(`http://sandbox/provider-deletions/${operationId}/receipt`, {
      method: "POST",
      headers: {
        "content-type": "application/json", "x-naelao-tenant-id": tenant, "x-naelao-user-id": "operator_1",
        "x-naelao-role": role, "x-naelao-internal-token": tenant === "tenant_1" ? token : await mintInternalToken(secret, tenant),
      },
      body: JSON.stringify({ confirm: true, evidenceRef, observedAt }),
    }), env);

    expect((await send("member")).status).toBe(403);
    expect(db.manualDeletionReceipt).toBeNull();
    const beforeDenial = structuredClone(db.deletionOperation);
    const foreign = await send("admin", "tenant_2");
    expect(foreign.status).toBe(409);
    expect(await foreign.json()).toMatchObject({ error_code: "sandbox_provider_deletion_operation_unavailable" });
    expect(db.deletionOperation).toEqual(beforeDenial);
    expect(db.manualDeletionReceipt).toBeNull();
    expect(db.writes).toEqual([]);
    const accepted = await send("admin");
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toMatchObject({ operationId, status: "confirmed_deleted", replay: false, evidenceRecorded: true });
    expect(db.deletionOperation.status).toBe("confirmed_deleted");
    expect(db.manualDeletionReceipt).toMatchObject({
      evidence_ref_hash: expect.stringMatching(/^[a-f0-9]{64}$/),
      operator_id_hash: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(JSON.stringify(db.manualDeletionReceipt)).not.toContain("provider-ticket-9031");
    expect(JSON.stringify(db.manualDeletionReceipt)).not.toContain("operator_1");
    const receiptBeforeReplay = { ...db.manualDeletionReceipt };
    const receiptInsertCount = db.writes.filter(write => write.sql.includes("INSERT OR IGNORE INTO sandbox_provider_deletion_manual_receipts")).length;
    const replay = await send("admin");
    expect(replay.status).toBe(200);
    expect(await replay.json()).toMatchObject({ operationId, status: "confirmed_deleted", replay: true, evidenceRecorded: true });
    expect(db.manualDeletionReceipt).toEqual(receiptBeforeReplay);
    const writesBeforeConflict = structuredClone(db.writes);
    const denied = await send("admin", "tenant_1", "different-ticket-9032");
    expect(denied.status).toBe(409);
    expect(await denied.json()).toMatchObject({ error_code: "sandbox_provider_deletion_evidence_conflict" });
    expect(db.manualDeletionReceipt).toEqual(receiptBeforeReplay);
    expect(db.writes).toEqual(writesBeforeConflict);
    expect(db.writes.filter(write => write.sql.includes("INSERT OR IGNORE INTO sandbox_provider_deletion_manual_receipts"))).toHaveLength(receiptInsertCount);
  });

  it("requires the separate operator secret to admit an evidence-pinned Agent37 template", async () => {
    const secret = "sandbox-test-platform-secret", operatorSecret = "separate-runtime-operator-secret";
    const token = await mintInternalToken(secret, "tenant_1"), db = new FakeD1();
    const env = { PLATFORM_DB: db as unknown as D1Database, PLATFORM_SECRET: secret, SANDBOX_RUNTIME_OPERATOR_SECRET: operatorSecret };
    const body = JSON.stringify({ digest: `sha256:${"a".repeat(64)}`, constraints: { provider: "agent37", region: "us", instanceType: "default",
      capabilities: ["exec", "files"], resources: [{ cpu: 2, memoryMiB: 4096, minDiskGiB: 2, maxDiskGiB: 12 }] },
      evidenceUrls: ["https://www.agent37.com/docs/agents-api/instances/create"], validUntil: new Date(Date.now()+24*60*60_000).toISOString(), reason: "Reviewed current provider contract." });
    const send = (operator: string, withToken = true) => app.fetch(new Request("http://sandbox/operator/templates/node/2026-11/verify", { method: "POST", headers: {
      "content-type":"application/json", "x-naelao-tenant-id":"tenant_1", "x-naelao-user-id":"operator_1", "x-naelao-role":"member",
      ...(withToken ? { "x-naelao-internal-token":token } : {}), "x-runtime-operator-secret":operator, "x-runtime-operator-id":"ops_1",
    }, body }), env);
    expect((await send(operatorSecret, false)).status).toBe(403);
    expect(db.writes).toHaveLength(0);
    expect((await send("wrong-secret")).status).toBe(403);
    expect(db.writes).toHaveLength(0);
    const accepted = await send(operatorSecret);
    expect(accepted.status).toBe(201);
    expect(await accepted.json()).toMatchObject({ templateId:"node", version:"2026-11", status:"verified" });
    expect(db.writes.some(write => write.sql.includes("INSERT INTO sandbox_template_audit"))).toBe(true);
  });
});

describe("computer create admission, configuration, filesystem and persistence branches", () => {
  const secret = "sandbox-create-branches-secret";
  class CreateD1 extends FakeD1 {
    erasedProject = false;
    space: Record<string, unknown> | null = { id: "space_1" };
    membershipRole: string | null = null;
    connection: Record<string, unknown> | null = null;
    ownFilesystem: Record<string, unknown> | null = null;
    filesystemOwnedElsewhere = false;
    batchMode: "ok" | "throw" | "unsuccessful" = "ok";
    racedOperation: { payload_hash: string; result_json: string | null } | null = null;
    override async first<T>(sql: string, values: unknown[]): Promise<T | null> {
      if (sql.includes("FROM workspace_erasure_tombstones")) return (this.erasedProject ? { erased: 1 } : null) as T | null;
      if (sql.includes("SELECT id FROM spaces")) return (this.space && values[0] === this.space.id ? this.space : null) as T | null;
      if (sql.includes("FROM space_members")) return (this.membershipRole ? { role: this.membershipRole } : null) as T | null;
      if (sql.includes("FROM sandbox_connections")) return this.connection as T | null;
      if (sql.includes("FROM sandbox_filesystems WHERE id=? AND tenant_id=? AND owner_id=?")) return this.ownFilesystem as T | null;
      if (sql.includes("SELECT id FROM sandbox_filesystems WHERE id=?"))
        return (this.filesystemOwnedElsewhere || this.ownFilesystem ? { id: values[0] } : null) as T | null;
      if (sql.includes("SELECT payload_hash,result_json FROM sandbox_operations")) return this.racedOperation as T | null;
      return super.first<T>(sql, values);
    }
    override async batch(statements: FakeD1Statement[]) {
      if (this.batchMode === "throw") throw new Error("simulated D1 unavailable");
      const results = await super.batch(statements);
      return this.batchMode === "unsuccessful" ? results.map((result, index) => ({ ...result, success: index !== 0 })) : results;
    }
  }
  const baseBody = { scope: {}, templateId: "node", templateVersion: "1", filesystemId: "fs_1", resources: { cpu: 1, memoryMiB: 1024, diskGiB: 10 } };
  async function create(db: CreateD1, body: Record<string, unknown>, options: { role?: string; key?: string; agents?: Fetcher | undefined } = {}) {
    return app.fetch(new Request("http://sandbox/computers", { method: "POST", headers: {
      "content-type": "application/json", "idempotency-key": options.key ?? "create-branch",
      "x-naelao-tenant-id": "tenant_1", "x-naelao-user-id": "user_1", "x-naelao-role": options.role ?? "owner",
      "x-naelao-internal-token": await mintInternalToken(secret, "tenant_1"),
    }, body: JSON.stringify(body) }), { PLATFORM_DB: db as unknown as D1Database, PLATFORM_SECRET: secret, ...(options.agents ? { AGENTS_WORKER: options.agents } : {}) });
  }
  const projectScope = { scope: { spaceId: "space_1", projectId: "project_1" } };
  const notErased = { fetch: async () => Response.json({ erased: false }) } as unknown as Fetcher;

  it.each([
    { name: "an erasure tombstone", setup: (db: CreateD1) => { db.erasedProject = true; }, agents: undefined, status: 410, code: "workspace_erased" },
    { name: "an erasure reported by the workspace service", setup: () => undefined,
      agents: { fetch: async () => Response.json({ erased: true }) } as unknown as Fetcher, status: 410, code: "workspace_erased" },
    { name: "an unreachable erasure check", setup: () => undefined, agents: undefined, status: 503, code: "workspace_erasure_check_unavailable" },
    { name: "a failing erasure check", setup: () => undefined,
      agents: { fetch: async () => Response.json({}, { status: 500 }) } as unknown as Fetcher, status: 503, code: "workspace_erasure_check_unavailable" },
  ])("refuses a Project computer behind $name before any write", async ({ setup, agents, status, code }) => {
    const db = new CreateD1();
    setup(db);
    const response = await create(db, { ...baseBody, ...projectScope }, { agents });
    expect(response.status).toBe(status);
    expect(await response.json()).toMatchObject({ error_code: code });
    expect(db.writes).toHaveLength(0);
  });

  it.each([
    { name: "a missing Space", space: null, role: "owner", membership: null, status: 404, code: "space_not_found" },
    { name: "a product end user without Space membership", space: { id: "space_1" }, role: "product_end_user", membership: null, status: 403, code: "forbidden" },
    { name: "a product end user who is only a Space member", space: { id: "space_1" }, role: "product_end_user", membership: "member", status: 403, code: "forbidden" },
  ])("refuses $name before any write", async ({ space, role, membership, status, code }) => {
    const db = new CreateD1();
    db.space = space; db.membershipRole = membership;
    const response = await create(db, { ...baseBody, ...projectScope }, { role, agents: notErased });
    expect(response.status).toBe(status);
    expect(await response.json()).toMatchObject({ error_code: code });
    expect(db.writes).toHaveLength(0);
  });

  it("admits a product end user who administers the Space and binds the computer to the caller", async () => {
    const db = new CreateD1();
    db.membershipRole = "admin";
    const response = await create(db, { ...baseBody, ...projectScope, scope: { ...projectScope.scope, tenantId: "tenant_other", ownerId: "user_other" } },
      { role: "product_end_user", agents: notErased });
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ computer: { scope: { tenantId: "tenant_1", ownerId: "user_1", spaceId: "space_1", projectId: "project_1" } } });
    const insert = db.writes.find(write => write.sql.includes("INSERT INTO sandbox_computers"));
    expect(insert?.values.slice(1, 5)).toEqual(["tenant_1", "user_1", "space_1", "project_1"]);
  });

  it.each([
    { name: "a Project without its Space", patch: { scope: { projectId: "project_1" } }, code: "invalid_scope" },
    { name: "a malformed scope value", patch: { scope: { spaceId: "space 1" } }, code: "invalid_scope" },
    { name: "a scope that is a list", patch: { scope: [] }, code: "invalid_scope" },
    { name: "zero CPUs", patch: { resources: { cpu: 0, memoryMiB: 1024, diskGiB: 10 } }, code: "invalid_resources" },
    { name: "fractional memory", patch: { resources: { cpu: 1, memoryMiB: 1024.5, diskGiB: 10 } }, code: "invalid_resources" },
    { name: "a malformed template id", patch: { templateId: "node/../x" }, code: "invalid_computer_config" },
    { name: "a missing filesystem id", patch: { filesystemId: undefined }, code: "invalid_computer_config" },
    { name: "an unknown provider", patch: { provider: "unknown-cloud" }, code: "invalid_provider" },
    { name: "a malformed connection id", patch: { provider: "agent37", connectionId: "bad id" }, code: "invalid_provider_connection" },
    { name: "an Agent37 computer without a connection", patch: { provider: "agent37" }, code: "provider_connection_required" },
    { name: "a connection on a non-Agent37 provider", patch: { provider: "cloudflare", connectionId: "conn_1" }, code: "provider_connection_mismatch" },
  ])("rejects $name with $code before any write", async ({ patch, code }) => {
    const db = new CreateD1();
    const response = await create(db, { ...baseBody, ...patch });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error_code: code });
    expect(db.writes).toHaveLength(0);
  });

  it("returns provider_connection_not_found for a connection the caller does not own", async () => {
    const db = new CreateD1();
    const response = await create(db, { ...baseBody, provider: "agent37", connectionId: "conn_foreign" });
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error_code: "provider_connection_not_found" });
    expect(db.writes).toHaveLength(0);
  });

  it.each([
    { name: "a filesystem id owned by another tenant or owner", own: null, elsewhere: true },
    { name: "the caller's filesystem from another Project", own: { id: "fs_1", space_id: "space_1", project_id: "project_2", branch: "main" }, elsewhere: false },
    { name: "the caller's filesystem on another branch", own: { id: "fs_1", space_id: "space_1", project_id: "project_1", branch: "feature" }, elsewhere: false },
  ])("refuses $name as filesystem_scope_mismatch before any write", async ({ own, elsewhere }) => {
    const db = new CreateD1();
    db.ownFilesystem = own; db.filesystemOwnedElsewhere = elsewhere;
    const response = await create(db, { ...baseBody, ...projectScope }, { agents: notErased });
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error_code: "filesystem_scope_mismatch" });
    expect(db.writes).toHaveLength(0);
  });

  it("reuses the caller's matching filesystem without inserting another", async () => {
    const db = new CreateD1();
    db.ownFilesystem = { id: "fs_1", space_id: "space_1", project_id: "project_1", branch: "main" };
    const response = await create(db, { ...baseBody, ...projectScope }, { agents: notErased });
    expect(response.status).toBe(201);
    expect(db.writes.some(write => write.sql.includes("INSERT INTO sandbox_filesystems"))).toBe(false);
    expect(db.writes.map(write => write.sql)).toEqual([expect.stringContaining("INSERT INTO sandbox_computers"), expect.stringContaining("INSERT INTO sandbox_operations")]);
  });

  it("reports operation_indeterminate for a journaled create that has no stored result", async () => {
    const db = new CreateD1();
    const first = await create(db, baseBody);
    expect(first.status).toBe(201);
    db.operations.set("tenant_1:create-branch", { ...db.operations.get("tenant_1:create-branch")!, result_json: null });
    const replay = await create(db, baseBody);
    expect(replay.status).toBe(409);
    expect(await replay.json()).toMatchObject({ error_code: "operation_indeterminate" });
  });

  it.each([
    { name: "no concurrent create", raced: "none", status: 503, code: "computer_create_failed" },
    { name: "a concurrent create with a different payload", raced: "different", status: 409, code: "idempotency_conflict" },
    { name: "a concurrent create without a stored result", raced: "pending", status: 409, code: "operation_indeterminate" },
  ] as const)("resolves a failed create batch with $name", async ({ raced, status, code }) => {
    const db = new CreateD1();
    db.batchMode = "throw";
    if (raced === "different") db.racedOperation = { payload_hash: "other-payload", result_json: null };
    if (raced === "pending") db.racedOperation = { payload_hash: await sha256Hex(JSON.stringify(baseBody)), result_json: null };
    const response = await create(db, baseBody);
    expect(response.status).toBe(status);
    expect(await response.json()).toMatchObject({ error_code: code });
    expect(db.computers.size).toBe(0);
  });

  it("replays the stored result when a concurrent identical create won the batch", async () => {
    const db = new CreateD1();
    db.batchMode = "throw";
    const stored = { computer: { id: "cmp_winner" }, operation: { id: "op_winner", status: "complete" } };
    db.racedOperation = { payload_hash: await sha256Hex(JSON.stringify(baseBody)), result_json: JSON.stringify(stored) };
    const response = await create(db, baseBody);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(stored);
  });

  it("returns computer_create_failed when D1 reports an unsuccessful statement", async () => {
    const db = new CreateD1();
    db.batchMode = "unsuccessful";
    const response = await create(db, baseBody);
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ error_code: "computer_create_failed" });
  });
});

async function sha256Hex(text: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(bytes)].map(value => value.toString(16).padStart(2, "0")).join("");
}
