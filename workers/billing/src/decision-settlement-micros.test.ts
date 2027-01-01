import { describe, expect, it } from "vitest";
import { mintInternalToken } from "@naelao/http";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createFakeD1 } from "../../../tests/stubs/d1-sqlite.js";
import worker from "./index.js";

const tenant = "org-a";
const secret = "decision-settlement-test-secret";

function harness() {
  const db = createFakeD1([
    readFileSync(join(__dirname, "../../../infra/migrations/0336_billing_shadow_decisions.sql"), "utf8"),
    "CREATE TABLE orgs(id TEXT PRIMARY KEY)",
    "CREATE TABLE spaces(id TEXT PRIMARY KEY)",
    `CREATE TABLE usage_events(trace_id TEXT,id TEXT PRIMARY KEY,org_id TEXT NOT NULL,space_id TEXT,event_type TEXT NOT NULL,quantity INTEGER NOT NULL,
      recorded_at TEXT NOT NULL,event_hash TEXT UNIQUE,schema_version INTEGER NOT NULL,unit TEXT NOT NULL,rate_card_version TEXT,cost_credits INTEGER,
      project_id TEXT,run_id TEXT,provider TEXT,model_id TEXT,payer_kind TEXT,decision TEXT,charge_micros INTEGER,provider_cost_micros INTEGER,price_status TEXT,payer_id TEXT,originator_user_id TEXT)`,
    `CREATE TABLE decision_call_reservations(id TEXT PRIMARY KEY,org_id TEXT NOT NULL,space_id TEXT NOT NULL,project_id TEXT,run_id TEXT NOT NULL,
      model_id TEXT NOT NULL,price_snapshot TEXT NOT NULL,input_usd_per_token REAL NOT NULL,output_usd_per_token REAL NOT NULL,max_tokens INTEGER NOT NULL,
      max_credits INTEGER NOT NULL,status TEXT NOT NULL,actual_tokens INTEGER,cost_credits INTEGER,rate_card_version TEXT,created_at TEXT NOT NULL DEFAULT(datetime('now')),
      updated_at TEXT NOT NULL DEFAULT(datetime('now')),provider_generation_id TEXT,provider_cost_usd REAL,usage_evidence_source TEXT,
      charge_micros INTEGER,provider_cost_micros INTEGER,payer_id TEXT,originator_user_id TEXT)`,
    `CREATE TABLE llm_token_reservations(hold_micros INTEGER,id TEXT PRIMARY KEY,org_id TEXT NOT NULL,space_id TEXT NOT NULL,run_id TEXT NOT NULL,estimated_tokens INTEGER NOT NULL,status TEXT NOT NULL,
      max_charge_micros INTEGER,created_at TEXT NOT NULL,expires_at TEXT NOT NULL)`,
    readFileSync(join(__dirname, "../../../infra/migrations/0340_credit_wallet_usage_micros.sql"), "utf8"),
    readFileSync(join(__dirname, "../../../infra/migrations/0345_usage_quota_daily_rollups.sql"), "utf8"),
  ]);
  return db;
}

describe("decision settlement micro-USD recording", () => {
  it("atomically admits only one concurrent Decision hold at the free daily limit", async () => {
    const db = harness();
    const token = await mintInternalToken(secret, tenant);
    const priceSnapshot = new Date().toISOString();
    const reserve = (id: string) => worker.fetch!(new Request("https://billing.test/internal/decisions/reservations/reserve", {
      method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": tenant, "x-naelao-internal-token": token },
      body: JSON.stringify({ reservation_id: id, run_id: id, space_id: "space-1", model_id: "openrouter/vendor/model",
        price_snapshot: priceSnapshot, input_usd_per_token: 0.000001, output_usd_per_token: 0.000001, max_tokens: 3_000_000, max_credits: 5 }),
    }), {
      ENVIRONMENT: "test", PLATFORM_SECRET: secret, PLATFORM_DB: db,
      QUOTA_CACHE: { get: async () => null, put: async () => undefined, delete: async () => undefined },
    } as never, {} as never);
    const responses = await Promise.all([reserve("race-a"), reserve("race-b")]);
    expect(responses.map(response => response.status).sort()).toEqual([201, 402]);
    expect(db.db.prepare("SELECT COALESCE(SUM(max_tokens),0) AS held FROM decision_call_reservations WHERE status='held'").get())
      .toEqual({ held: 3_000_000 });
  });

  it("logs Decision reservation window refusals in non-blocking shadow mode", async () => {
    const db = harness();
    const tasks: Promise<unknown>[] = [];
    const token = await mintInternalToken(secret, tenant);
    const response = await worker.fetch!(new Request("https://billing.test/internal/decisions/reservations/reserve", {
      method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": tenant, "x-naelao-internal-token": token },
      body: JSON.stringify({ reservation_id: "shadow-res-1", run_id: "shadow-run-1", space_id: "space-1", model_id: "openrouter/vendor/model",
        price_snapshot: new Date().toISOString(), input_usd_per_token: 0.000001, output_usd_per_token: 0.000001, max_tokens: 10, max_credits: 5 }),
    }), {
      ENVIRONMENT: "test", PLATFORM_SECRET: secret, PLATFORM_DB: db,
      QUOTA_CACHE: { get: async () => null, put: async () => undefined, delete: async () => undefined },
      SPACES_WORKER: { fetch: async () => Response.json({ plan: { cycle_start: "2026-12-01T00:00:00.000Z", cycle_end: "2027-01-01T00:00:00.000Z",
        included_credits: 1, window_credits: { per5h: 1, perDay: 1, perWeek: 1 } } }) },
    } as never, { waitUntil: (task: Promise<unknown>) => tasks.push(task) } as never);

    expect(response.status).toBe(201);
    await Promise.all(tasks);
    expect(db.db.prepare("SELECT reservation_id,run_id,would_refuse FROM billing_shadow_decisions").get())
      .toEqual({ reservation_id: "shadow-res-1", run_id: "shadow-run-1", would_refuse: 1 });
    expect(db.db.prepare("SELECT status FROM decision_call_reservations WHERE id='shadow-res-1'").get()).toEqual({ status: "held" });
  });

  it("stores provider cost and margin-adjusted charge in the reservation and usage row", async () => {
    const db = harness();
    await db.prepare(`INSERT INTO decision_call_reservations(id,org_id,space_id,project_id,run_id,model_id,price_snapshot,input_usd_per_token,
      output_usd_per_token,max_tokens,max_credits,status,payer_id,originator_user_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,'held',?,?)`)
      .bind("res-1", tenant, "space-1", "bot-1", "run-1", "openrouter/vendor/model", "{}", 0, 0, 1_000, 100, tenant, "user-a").run();
    const token = await mintInternalToken(secret, tenant);
    const request = () => new Request("https://billing.test/internal/decisions/reservations/settle", {
      method: "POST",
      headers: { "content-type": "application/json", "x-naelao-tenant-id": tenant, "x-naelao-internal-token": token },
      body: JSON.stringify({ reservation_id: "res-1", outcome: "confirmed", input_tokens: 400, output_tokens: 40,
        cost_usd: 0.005, generation_id: "gen-dec-a", evidence_source: "openrouter_response", model_id: "openrouter/vendor/model" }),
    });
    const env = { ENVIRONMENT: "test", PLATFORM_SECRET: secret, PLATFORM_DB: db,
      QUOTA_CACHE: { get: async () => null, put: async () => undefined, delete: async () => undefined } } as never;
    const response = await worker.fetch!(request(), env, {} as never);

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ settled: true, charge_micros: 6_500, provider_cost_micros: 5_000 });
    await expect(db.prepare("SELECT cost_credits,charge_micros,provider_cost_micros FROM decision_call_reservations WHERE id='res-1'").first()).resolves.toEqual({
      cost_credits: 50, charge_micros: 6_500, provider_cost_micros: 5_000,
    });
    await expect(db.prepare("SELECT cost_credits,charge_micros,provider_cost_micros,payer_id,originator_user_id FROM usage_events WHERE id='decision:org-a:res-1'").first()).resolves.toEqual({
      cost_credits: null, charge_micros: 6_500, provider_cost_micros: 5_000, payer_id: tenant, originator_user_id: "user-a",
    });
    await expect(db.prepare("SELECT usage_event_id,payer_kind,payer_id,charge_micros,provider_cost_micros FROM credit_wallet_usage_ledger").first()).resolves.toEqual({
      usage_event_id: "decision:org-a:res-1", payer_kind: "space_wallet", payer_id: tenant, charge_micros: 6_500, provider_cost_micros: 5_000,
    });
    const repeated = await worker.fetch!(request(), env, {} as never);
    await expect(repeated.json()).resolves.toMatchObject({ settled: true, deduplicated: true, charge_micros: 6_500, provider_cost_micros: 5_000 });
  });
});
