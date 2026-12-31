import { afterEach, describe, expect, it, vi } from "vitest";
import { mintInternalToken } from "@naelao/http";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createFakeD1 } from "../../../tests/stubs/d1-sqlite.js";
import worker from "./index.js";

const tenant = "month-boundary-org";
const secret = "decision-month-boundary-test-secret";

function harness() {
  return createFakeD1([
    readFileSync(join(__dirname, "../../../infra/migrations/0336_billing_shadow_decisions.sql"), "utf8"),
    "CREATE TABLE orgs(id TEXT PRIMARY KEY)",
    "CREATE TABLE spaces(id TEXT PRIMARY KEY)",
    `CREATE TABLE usage_events(trace_id TEXT,id TEXT PRIMARY KEY,org_id TEXT NOT NULL,space_id TEXT,event_type TEXT NOT NULL,quantity INTEGER NOT NULL,
      recorded_at TEXT NOT NULL,event_hash TEXT UNIQUE,schema_version INTEGER NOT NULL,unit TEXT NOT NULL,rate_card_version TEXT,cost_credits INTEGER,
      project_id TEXT,run_id TEXT,provider TEXT,model_id TEXT,payer_kind TEXT,decision TEXT,charge_micros INTEGER,provider_cost_micros INTEGER,
      price_status TEXT,payer_id TEXT,originator_user_id TEXT)`,
    `CREATE TABLE decision_call_reservations(id TEXT PRIMARY KEY,org_id TEXT NOT NULL,space_id TEXT NOT NULL,project_id TEXT,run_id TEXT NOT NULL,
      model_id TEXT NOT NULL,price_snapshot TEXT NOT NULL,input_usd_per_token REAL NOT NULL,output_usd_per_token REAL NOT NULL,max_tokens INTEGER NOT NULL,
      max_credits INTEGER NOT NULL,status TEXT NOT NULL,actual_tokens INTEGER,cost_credits INTEGER,rate_card_version TEXT,
      created_at TEXT NOT NULL DEFAULT(datetime('now')),updated_at TEXT NOT NULL DEFAULT(datetime('now')),provider_generation_id TEXT,
      provider_cost_usd REAL,usage_evidence_source TEXT,charge_micros INTEGER,provider_cost_micros INTEGER,payer_id TEXT,originator_user_id TEXT)`,
    readFileSync(join(__dirname, "../../../infra/migrations/0340_credit_wallet_usage_micros.sql"), "utf8"),
  ]);
}

afterEach(() => vi.useRealTimers());

describe("Decision settlement at a UTC month boundary", () => {
  it("records confirmed usage in the settlement month when a held reservation crosses the boundary", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2027-01-01T00:00:00.000Z"));
    const db = harness();
    await db.prepare(`INSERT INTO decision_call_reservations(id,org_id,space_id,project_id,run_id,model_id,price_snapshot,
      input_usd_per_token,output_usd_per_token,max_tokens,max_credits,status,created_at,updated_at,payer_id)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,'held',?,?,?)`)
      .bind("dec-month-crossing", tenant, "space-1", null, "run-1", "openrouter/vendor/model", "{}", 0, 0, 100, 10,
        "2026-12-31T23:59:59.000Z", "2026-12-31T23:59:59.000Z", tenant).run();

    const token = await mintInternalToken(secret, tenant);
    const request = () => new Request("https://billing.test/internal/decisions/reservations/settle", {
      method: "POST",
      headers: { "content-type": "application/json", "x-naelao-tenant-id": tenant, "x-naelao-internal-token": token },
      body: JSON.stringify({ reservation_id: "dec-month-crossing", outcome: "confirmed", input_tokens: 10, output_tokens: 2,
        cost_usd: 0.001, generation_id: "gen-month-crossing", evidence_source: "openrouter_response", model_id: "openrouter/vendor/model" }),
    });
    const env = { ENVIRONMENT: "test", PLATFORM_SECRET: secret, PLATFORM_DB: db,
      QUOTA_CACHE: { get: async () => null, put: async () => undefined, delete: async () => undefined } } as never;

    const response = await worker.fetch!(request(), env, {} as never);
    expect(response.status).toBe(200);
    expect(db.db.prepare("SELECT status,created_at,updated_at FROM decision_call_reservations WHERE id='dec-month-crossing'").get())
      .toEqual({ status: "settled", created_at: "2026-12-31T23:59:59.000Z", updated_at: "2027-01-01T00:00:00.000Z" });
    expect(db.db.prepare("SELECT quantity,recorded_at FROM usage_events WHERE id=?").get(`decision:${tenant}:dec-month-crossing`))
      .toEqual({ quantity: 12, recorded_at: "2027-01-01T00:00:00.000Z" });

    const replay = await worker.fetch!(request(), env, {} as never);
    expect(replay.status).toBe(200);
    expect(db.db.prepare("SELECT COUNT(*) AS count FROM usage_events WHERE id=?").get(`decision:${tenant}:dec-month-crossing`))
      .toEqual({ count: 1 });
  });
});
