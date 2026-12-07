import { describe, expect, it } from "vitest";
import { createFakeD1 } from "../../../tests/stubs/d1-sqlite.js";
import { insertUsageEventRow } from "./usage-event-dao.js";

function harness() {
  const fake = createFakeD1([`CREATE TABLE usage_events (
    id TEXT PRIMARY KEY, org_id TEXT NOT NULL, space_id TEXT, event_type TEXT NOT NULL, quantity INTEGER NOT NULL,
    recorded_at TEXT NOT NULL, event_hash TEXT UNIQUE, schema_version INTEGER NOT NULL, unit TEXT NOT NULL,
    rate_card_version TEXT, cost_credits INTEGER, project_id TEXT, installation_id TEXT, run_id TEXT,
    provider TEXT, model_id TEXT, connector_provider TEXT, runtime_tier INTEGER, subject_hash TEXT,
    payer_kind TEXT, decision TEXT, service_identity_id TEXT, service_authorization_revision TEXT,
    metadata_json TEXT, input_tokens INTEGER, output_tokens INTEGER, seed_batch_id TEXT
  );`]);
  return fake;
}

describe("usage event DAO", () => {
  it("uses one insert path for product dimensions and reversible QA batches", async () => {
    const db = harness();
    const base = {
      id: "qa:batch-1:event-1", orgId: "tenant-a", spaceId: "space-a", eventType: "api_call", quantity: 1,
      recordedAt: "2025-03-01T00:00:00.000Z", eventHash: "hash-1", schemaVersion: 2, unit: "units",
      payerKind: "unknown", decision: "not_billable", seedBatchId: "batch-1",
    };
    expect(await insertUsageEventRow(db as unknown as D1Database, base)).toEqual({ inserted: true });
    expect(await insertUsageEventRow(db as unknown as D1Database, base)).toEqual({ inserted: false });
    expect(db.db.prepare("SELECT org_id,recorded_at,seed_batch_id,decision FROM usage_events").get()).toEqual({
      org_id: "tenant-a", recorded_at: "2025-03-01T00:00:00.000Z", seed_batch_id: "batch-1", decision: "not_billable",
    });
  });

  it("omits optional post-migration columns unless their inputs are present", async () => {
    const db = harness();
    expect(await insertUsageEventRow(db as unknown as D1Database, {
      id: "event-1", orgId: "tenant-a", eventType: "api_call", quantity: 1, recordedAt: "2026-12-07T00:00:00.000Z",
      eventHash: "hash-2", schemaVersion: 1, unit: "units",
    })).toEqual({ inserted: true });
    expect(db.db.prepare("SELECT seed_batch_id,metadata_json,input_tokens FROM usage_events").get()).toEqual({
      seed_batch_id: null, metadata_json: null, input_tokens: null,
    });
  });
});
