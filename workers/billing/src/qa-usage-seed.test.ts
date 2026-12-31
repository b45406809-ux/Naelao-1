import { describe, expect, it } from "vitest";
import { mintInternalToken } from "@naelao/http";
import { createFakeD1 } from "../../../tests/stubs/d1-sqlite.js";
import worker from "./index.js";

const tenantId = "tenant-lab";
const platformSecret = "billing-qa-platform-secret";
const qaSecret = "separate-billing-qa-secret";

function harness() {
  const db = createFakeD1([
    "CREATE TABLE orgs(id TEXT PRIMARY KEY,status TEXT NOT NULL,qa_lab INTEGER NOT NULL DEFAULT 0)",
    "INSERT INTO orgs VALUES('tenant-lab','active',1)",
    "CREATE TABLE spaces(id TEXT PRIMARY KEY,tenant_id TEXT NOT NULL,status TEXT NOT NULL)",
    "INSERT INTO spaces VALUES('space-lab','tenant-lab','active')",
    `CREATE TABLE usage_events (trace_id TEXT,
      id TEXT PRIMARY KEY, org_id TEXT NOT NULL, space_id TEXT, event_type TEXT NOT NULL, quantity INTEGER NOT NULL,
      recorded_at TEXT NOT NULL, event_hash TEXT UNIQUE, schema_version INTEGER NOT NULL, unit TEXT NOT NULL,
      rate_card_version TEXT, cost_credits INTEGER, project_id TEXT, installation_id TEXT, run_id TEXT,
      provider TEXT, model_id TEXT, connector_provider TEXT, runtime_tier INTEGER, subject_hash TEXT,
      payer_kind TEXT, decision TEXT, service_identity_id TEXT, service_authorization_revision TEXT,
      metadata_json TEXT, input_tokens INTEGER, output_tokens INTEGER, seed_batch_id TEXT
    )`,
  ]);
  const deletedKeys: string[] = [];
  const queued: unknown[] = [];
  const env = {
    ENVIRONMENT: "staging",
    QA_SEED_ENABLED: "true",
    QA_SEED_SECRET: qaSecret,
    PLATFORM_SECRET: platformSecret,
    PLATFORM_DB: db,
    QUOTA_CACHE: { get: async () => null, put: async () => undefined, delete: async (key: string) => { deletedKeys.push(key); } },
    BILLING_EVENTS: { send: async (event: unknown) => { queued.push(event); } },
  };
  const post = async (path: string, body: unknown, overrides: { tenant?: string; secret?: string; token?: boolean; enabled?: string; environment?: string } = {}) => {
    const tenant = overrides.tenant ?? tenantId;
    const token = overrides.token === false ? "invalid" : await mintInternalToken(platformSecret, tenant);
    return worker.fetch(new Request(`https://billing.test${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-naelao-tenant-id": tenant,
        "x-naelao-internal-token": token,
        "x-naelao-qa-seed-secret": overrides.secret ?? qaSecret,
      },
      body: JSON.stringify(body),
    }), {
      ...env,
      ...(overrides.enabled ? { QA_SEED_ENABLED: overrides.enabled } : {}),
      ...(overrides.environment ? { ENVIRONMENT: overrides.environment } : {}),
    } as never, {} as never);
  };
  return { db, post, deletedKeys, queued };
}

const seedBody = {
  seed_batch_id: "history-v1",
  space_id: "space-lab",
  rows: [
    { row_id: "api-1", event_type: "api_call", quantity: 1, recorded_at: "2025-01-01T00:00:00.000Z" },
    { row_id: "llm-1", event_type: "llm_tokens", quantity: 400, recorded_at: "2025-01-02T00:00:00.000Z" },
  ],
};

describe("staging QA usage seeding", () => {
  it("requires both credentials, staging enablement and the qa_lab tenant marker", async () => {
    const h = harness();
    for (const response of [
      await h.post("/internal/qa/seed/usage-rows", seedBody, { token: false }),
      await h.post("/internal/qa/seed/usage-rows", seedBody, { secret: "wrong" }),
      await h.post("/internal/qa/seed/usage-rows", seedBody, { enabled: "false" }),
      await h.post("/internal/qa/seed/usage-rows", seedBody, { environment: "production" }),
      await h.post("/internal/qa/seed/usage-rows", seedBody, { tenant: "other-tenant" }),
    ]) expect(response.status).toBe(404);
    expect(h.db.db.prepare("SELECT COUNT(*) AS n FROM usage_events").get()).toEqual({ n: 0 });
  });

  it("inserts a bounded dated batch idempotently without subscription metering", async () => {
    const h = harness();
    const first = await h.post("/internal/qa/seed/usage-rows", seedBody);
    expect(first.status).toBe(200);
    await expect(first.json()).resolves.toMatchObject({ seed_batch_id: "history-v1", inserted: 2, deduplicated: 0 });
    const retry = await h.post("/internal/qa/seed/usage-rows", seedBody);
    await expect(retry.json()).resolves.toMatchObject({ inserted: 0, deduplicated: 2 });
    expect(h.db.db.prepare("SELECT COUNT(*) AS n FROM usage_events WHERE org_id=? AND seed_batch_id=?").get(tenantId, "history-v1")).toEqual({ n: 2 });
    expect(h.db.db.prepare("SELECT COUNT(*) AS n FROM usage_events WHERE decision='not_billable' AND payer_kind='unknown'").get()).toEqual({ n: 2 });
    expect(h.queued).toHaveLength(0);
    expect(h.deletedKeys).toContain(`quota:${tenantId}:api_calls`);
  });

  it("rejects invalid, duplicate, future-dated and out-of-tenant Space rows before writing", async () => {
    const h = harness();
    const base = { ...seedBody, rows: [seedBody.rows[0]] };
    const invalid = await h.post("/internal/qa/seed/usage-rows", { ...base, rows: [{ ...seedBody.rows[0], recorded_at: "2999-01-01T00:00:00.000Z" }] });
    const duplicate = await h.post("/internal/qa/seed/usage-rows", { ...base, rows: [seedBody.rows[0], seedBody.rows[0]] });
    const otherSpace = await h.post("/internal/qa/seed/usage-rows", { ...base, space_id: "space-other" });
    expect(invalid.status).toBe(400);
    expect(duplicate.status).toBe(400);
    expect(otherSpace.status).toBe(404);
    expect(h.db.db.prepare("SELECT COUNT(*) AS n FROM usage_events").get()).toEqual({ n: 0 });
  });

  it("unseeds only the requested tenant and batch", async () => {
    const h = harness();
    await h.post("/internal/qa/seed/usage-rows", seedBody);
    await h.post("/internal/qa/seed/usage-rows", { ...seedBody, seed_batch_id: "keep-v2", rows: [seedBody.rows[0]] });
    const response = await h.post("/internal/qa/unseed", { seed_batch_id: "history-v1" });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ seed_batch_id: "history-v1", deleted: 2 });
    expect(h.db.db.prepare("SELECT seed_batch_id FROM usage_events").get()).toEqual({ seed_batch_id: "keep-v2" });
    const repeat = await h.post("/internal/qa/unseed", { seed_batch_id: "history-v1" });
    await expect(repeat.json()).resolves.toEqual({ seed_batch_id: "history-v1", deleted: 0 });
  });
});
