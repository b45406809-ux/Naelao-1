import { describe, expect, it } from "vitest";
import { mintInternalToken } from "@naelao/http";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createFakeD1 } from "../../../tests/stubs/d1-sqlite.js";
import worker from "./index.js";

// D10.8.4 T0: project and payer on a settled decision call come from the held reservation. The agent
// settle request carries neither, and a settle body that names a different payer or project changes nothing.
const tenant = "org-a";
const secret = "settle-attribution-test-secret";
const migration = (name: string) => readFileSync(join(__dirname, "../../../infra/migrations", name), "utf8");

function harness() {
  return createFakeD1([
    migration("0336_billing_shadow_decisions.sql"),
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
    migration("0340_credit_wallet_usage_micros.sql"),
    migration("0345_usage_quota_daily_rollups.sql"),
  ]);
}

async function settle(db: ReturnType<typeof harness>, extra: Record<string, unknown>) {
  const token = await mintInternalToken(secret, tenant);
  const response = await worker.fetch!(new Request("https://billing.test/internal/decisions/reservations/settle", {
    method: "POST",
    headers: { "content-type": "application/json", "x-naelao-tenant-id": tenant, "x-naelao-internal-token": token },
    body: JSON.stringify({ reservation_id: "res-attr", outcome: "confirmed", input_tokens: 100, output_tokens: 10, cost_usd: 0.001,
      generation_id: "gen-attr-1", evidence_source: "openrouter_response", model_id: "openrouter/vendor/model", ...extra }),
  }), { ENVIRONMENT: "test", PLATFORM_SECRET: secret, PLATFORM_DB: db,
    QUOTA_CACHE: { get: async () => null, put: async () => undefined, delete: async () => undefined } } as never, {} as never);
  return response;
}

function holdReservation(db: ReturnType<typeof harness>) {
  return db.prepare(`INSERT INTO decision_call_reservations(id,org_id,space_id,project_id,run_id,model_id,price_snapshot,input_usd_per_token,
    output_usd_per_token,max_tokens,max_credits,status,payer_id,originator_user_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,'held',?,?)`)
    .bind("res-attr", tenant, "space-1", "project-held", "run-attr", "openrouter/vendor/model", "{}", 0, 0, 1_000, 100, "payer-held", "user-a").run();
}

describe("D10.8.4 settle attribution comes from the held reservation", () => {
  it("settles with the reservation's project and payer when the settle body names neither", async () => {
    const db = harness();
    await holdReservation(db);
    expect((await settle(db, {})).status).toBe(200);
    await expect(db.prepare("SELECT project_id,payer_id FROM usage_events WHERE id='decision:org-a:res-attr'").first())
      .resolves.toEqual({ project_id: "project-held", payer_id: "payer-held" });
  });

  it("ignores a settle body that names a different project or payer", async () => {
    const db = harness();
    await holdReservation(db);
    expect((await settle(db, { project_id: "project-forged", payer_id: "payer-forged" })).status).toBe(200);
    await expect(db.prepare("SELECT project_id,payer_id FROM usage_events WHERE id='decision:org-a:res-attr'").first())
      .resolves.toEqual({ project_id: "project-held", payer_id: "payer-held" });
  });
});
