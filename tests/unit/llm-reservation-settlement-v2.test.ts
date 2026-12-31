import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createFakeD1 } from "../stubs/d1-sqlite.js";
import billingWorker from "../../workers/billing/src/index.js";
import { mintInternalToken } from "@naelao/http";
import { RATE_CARD_VERSION } from "../../packages/billing-core/src/index.js";

const SECRET = "llm-reservation-v2-secret";
const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
const migration = (name: string) => readFileSync(join(__dirname, "../../infra/migrations", name), "utf8");
const USAGE_EVENTS = `CREATE TABLE usage_events(id TEXT PRIMARY KEY,org_id TEXT NOT NULL,space_id TEXT,event_type TEXT NOT NULL,
  quantity INTEGER NOT NULL DEFAULT 1,recorded_at TEXT NOT NULL,event_hash TEXT UNIQUE);`;
function billingDb() {
  return createFakeD1([
    USAGE_EVENTS,
    migration("0098_llm_token_reservations.sql"), migration("0109_usage_events_v2.sql"),
    migration("0281_scheduled_service_billing_attribution.sql"), migration("0309_usage_events_metadata.sql"),
    migration("0312_usage_events_token_split.sql"), migration("0315_group_llm_billing_attribution.sql"),
    migration("0325_usage_events_micro_usd.sql"), migration("0327_usage_events_price_status.sql"), migration("0372_provisioner_cleanup_outbox.sql"),
    migration("0328_llm_token_reservations_max_charge_micros.sql"), migration("0329_llm_token_reservations_project_attribution.sql"),
    migration("0330_llm_reservations_payer_attribution.sql"), migration("0340_credit_wallet_usage_micros.sql"),
    migration("0343_llm_usage_chain_attribution.sql"),
  ]);
}

describe("LLM quota reservation v2 settlement", () => {
  it("settles a run into one plan quota event with model and cost provenance", async () => {
    const db = billingDb();
    db.db.prepare(`INSERT INTO llm_token_reservations(id,org_id,space_id,run_id,estimated_tokens,status,expires_at,payer_id)
      VALUES(?,?,?,?,?,'held',datetime('now','+10 minutes'),?)`).run("hold-1", "tenant-a", "space-a", "run-a", 500, "tenant-a");
    const metered: Array<Record<string, unknown>> = [];
    const token = await mintInternalToken(SECRET, "tenant-a");
    const response = await billingWorker.fetch(new Request("https://billing.naelao.com/internal/usage/llm-tokens/reservations/settle", {
      method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": token },
      body: JSON.stringify({ run_id: "run-a", actual_tokens: 240, model_id: "openai/gpt-4.1-mini", cost_credits: 4, rate_card_version: "catalog-2026-10-18" }),
    }), { ENVIRONMENT: "test", PLATFORM_SECRET: SECRET, PLATFORM_DB: db, QUOTA_CACHE: { async get() { return null; }, async put() {}, async delete() {} },
      BILLING_EVENTS: { async send(event: Record<string, unknown>) { metered.push(event); } } } as never, ctx);

    expect(response.status).toBe(200);
    expect(db.db.prepare("SELECT schema_version,unit,quantity,cost_credits,charge_micros,provider_cost_micros,rate_card_version,provider,model_id,payer_kind,decision FROM usage_events").get())
      .toEqual({ schema_version: 2, unit: "tokens", quantity: 240, cost_credits: null, charge_micros: 40_000, provider_cost_micros: null,
        rate_card_version: "catalog-2026-10-18", provider: "openai", model_id: "openai/gpt-4.1-mini",
        payer_kind: "plan_quota", decision: "charged" });
    expect(db.db.prepare("SELECT price_status,payer_id FROM usage_events").get()).toEqual({ price_status: "priced", payer_id: "tenant-a" });
    expect(db.db.prepare("SELECT status FROM llm_token_reservations WHERE id='hold-1'").get()).toEqual({ status: "settled" });
    expect(metered).toHaveLength(1);
    expect(metered[0]).toMatchObject({ schema_version: 2, unit: "tokens", payer_kind: "plan_quota", charge_micros: 40_000 });
    expect(metered[0]).not.toHaveProperty("cost_credits");
    expect(db.db.prepare("SELECT payer_kind,payer_id,charge_micros FROM credit_wallet_usage_ledger").get())
      .toEqual({ payer_kind: "space_wallet", payer_id: "tenant-a", charge_micros: 40_000 });
    const replay = await billingWorker.fetch(new Request("https://billing.naelao.com/internal/usage/llm-tokens/reservations/settle", {
      method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": token },
      body: JSON.stringify({ run_id: "run-a", actual_tokens: 240, model_id: "openai/gpt-4.1-mini", cost_credits: 4, rate_card_version: "catalog-2026-10-18" }),
    }), { ENVIRONMENT: "test", PLATFORM_SECRET: SECRET, PLATFORM_DB: db, QUOTA_CACHE: { async get() { return null; }, async put() {}, async delete() {} },
      BILLING_EVENTS: { async send(event: Record<string, unknown>) { metered.push(event); } } } as never, ctx);
    expect(replay.status).toBe(200);
    expect(await replay.json()).toMatchObject({ settled: true, deduplicated: true, actual_tokens: 240 });
    expect(db.db.prepare("SELECT COUNT(*) AS n FROM credit_wallet_usage_ledger").get()).toEqual({ n: 1 });
    expect(db.db.prepare("SELECT COUNT(*) AS n FROM usage_events WHERE run_id='run-a'").get()).toEqual({ n: 1 });
    expect(metered).toHaveLength(1);
    db.db.close();
  });
});

describe("LLM settlement token split (migration 0312)", () => {
  it("migration adds nullable input_tokens/output_tokens and settle writes them next to the total", async () => {
    const migration = readFileSync(join(__dirname, "../../infra/migrations/0312_usage_events_token_split.sql"), "utf8");
    expect(migration).toMatch(/ADD COLUMN input_tokens INTEGER;/);
    expect(migration).toMatch(/ADD COLUMN output_tokens INTEGER;/);
    const db = billingDb();
    db.db.prepare(`INSERT INTO llm_token_reservations(id,org_id,space_id,run_id,estimated_tokens,status,expires_at,payer_id)
      VALUES(?,?,?,?,?,'held',datetime('now','+10 minutes'),?)`).run("hold-1", "tenant-a", "space-a", "run-a", 500, "tenant-a");
    const token = await mintInternalToken(SECRET, "tenant-a");
    const response = await billingWorker.fetch(new Request("https://billing.naelao.com/internal/usage/llm-tokens/reservations/settle", {
      method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": token },
      body: JSON.stringify({ run_id: "run-a", actual_tokens: 240, input_tokens: 200, output_tokens: 40, price_missing: true, model_id: "openrouter/z-ai/glm-5.3-flash", cost_credits: 0, rate_card_version: "x" }),
    }), { ENVIRONMENT: "test", PLATFORM_SECRET: SECRET, PLATFORM_DB: db, QUOTA_CACHE: { async get() { return null; }, async put() {}, async delete() {} },
      BILLING_EVENTS: { async send() {} } } as never, ctx);
    expect(response.status).toBe(200);
    expect(db.db.prepare("SELECT quantity,input_tokens,output_tokens,cost_credits,charge_micros,price_status,metadata_json FROM usage_events").get())
      .toEqual({ quantity: 240, input_tokens: 200, output_tokens: 40, cost_credits: null, charge_micros: null, price_status: "missing", metadata_json: '{"price_missing":true}' });
    db.db.close();
  });
});

describe("unpriced recorded meters carry the rate card version and zero cost", () => {
  it("stamps storage_bytes_written with RATE_CARD_VERSION and cost_credits 0", async () => {
    const db = billingDb();
    const token = await mintInternalToken(SECRET, "tenant-a");
    const response = await billingWorker.fetch(new Request("https://billing.naelao.com/billing/usage", {
      method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": token },
      body: JSON.stringify({ schema_version: 2, event_type: "storage_bytes_written", quantity: 1024, unit: "bytes", space_id: "space-a", idempotency_key: "k1", payer_kind: "unknown", decision: "allowed" }),
    }), { ENVIRONMENT: "test", PLATFORM_SECRET: SECRET, PLATFORM_DB: db, QUOTA_CACHE: { async get() { return null; }, async put() {}, async delete() {} },
      BILLING_EVENTS: { async send() {} } } as never, ctx);
    expect(response.status).toBe(201);
    expect(db.db.prepare("SELECT rate_card_version,cost_credits,charge_micros,price_status FROM usage_events").get())
      .toEqual({ rate_card_version: RATE_CARD_VERSION, cost_credits: null, charge_micros: 0, price_status: "unpriced" });
    db.db.close();
  });
});
