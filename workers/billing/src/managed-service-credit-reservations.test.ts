import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { mintInternalToken } from "@naelao/http";
import worker from "./index.js";
import { chunkSize, effectiveLimit, reserveIncrementally } from "./composed-limits.js";
import { dispatchManagedServiceMeterOutbox } from "./index.js";
import { createFakeD1 } from "../../../tests/stubs/d1-sqlite.js";

const secret = "managed-service-test-secret";

// MS-29: the managed-service reservation tests run twice, with MANAGED_OFFERINGS_ENABLED off and on. The flag-on
// run seeds one offering and one approved agreement per capability row (test fixtures only), so existing behaviour
// must be identical. `quote_policy` here is the fixture's statement of what the legacy hard-coded rules meant.
let offeringsMode = false;
export const FIXTURE_QUOTE_POLICY: Record<string, "none" | "required_for_recurring" | "always"> = {
  agentmail: "required_for_recurring", cloudflare: "always",
};
export function seedOfferingsForCapabilities(db: ReturnType<typeof createFakeD1>["db"], quotePolicy: Record<string, string> = FIXTURE_QUOTE_POLICY) {
  const caps = db.prepare(`SELECT provider,service_id,version,category FROM managed_service_capability_versions c
    WHERE version=(SELECT MIN(version) FROM managed_service_capability_versions WHERE provider=c.provider AND service_id=c.service_id)`).all() as
    Array<{ provider: string; service_id: string; version: number; category: string }>;
  const ids = new Map<string, string[]>();
  for (const cap of caps) {
    // A test that seeds its own offering for a provider keeps full control of that provider's rows.
    if (db.prepare("SELECT 1 AS present FROM managed_service_offerings WHERE provider=? AND service_id=?").get(cap.provider, cap.service_id)
      && !db.prepare("SELECT 1 AS present FROM managed_service_offerings WHERE id=?").get(`offering-${cap.provider}-${cap.service_id}`)) continue;
    const id = `offering-${cap.provider}-${cap.service_id}`;
    db.prepare(`INSERT OR IGNORE INTO managed_service_offerings(id,provider,service_id,capability_version,resource_type,category,display_name,
      access_modes_json,strategies_json,regions_json,configuration_schema_json,charge_components_json,quote_policy,data_handling_json,
      preference_rank,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,'["managed"]','["first_party","managed_master"]','["*"]','{}','[]',?,'{}',100,'available',1,1)`)
      .run(id, cap.provider, cap.service_id, cap.version, "resource", cap.category ?? "model", `${cap.provider} ${cap.service_id}`, quotePolicy[cap.provider] ?? "none");
    ids.set(cap.provider, [...(ids.get(cap.provider) ?? []), id]);
  }
  for (const [provider, offeringIds] of ids) db.prepare(`INSERT OR IGNORE INTO managed_service_commercial_agreements(id,provider,agreement_type,
    permitted_offering_ids_json,permits_managed_provisioning,permits_master_account_distribution,permits_subaccount_distribution,permits_shared_resources,
    permitted_regions_json,effective_from,expires_at,verification_status,approved_by,approved_at,created_at,updated_at)
    VALUES(?,?,'standard_terms',?,1,1,0,0,'["*"]',0,NULL,'approved','test-operator',1,1,1)`).run(`agreement-${provider}`, provider, JSON.stringify(offeringIds));
}

function harness(planTier = "free", composed?: boolean, shadow = false) {
  const db = createFakeD1([
    `CREATE TABLE orgs(id TEXT PRIMARY KEY,plan_tier TEXT); INSERT INTO orgs VALUES('org-a','${planTier}'); CREATE TABLE subscriptions(org_id TEXT PRIMARY KEY); CREATE TABLE invoices(stripe_invoice_id TEXT);`,
    `CREATE TABLE spaces(id TEXT PRIMARY KEY,tenant_id TEXT,created_by TEXT); CREATE TABLE products(id TEXT PRIMARY KEY,tenant_id TEXT); CREATE TABLE product_end_users(product_space_id TEXT,end_user_id TEXT); CREATE TABLE product_user_subscriptions(product_id TEXT,end_user_id TEXT,plan_tier TEXT,status TEXT,current_period_end TEXT);`,
    `CREATE TABLE assistant_agentmail_accounts(id TEXT PRIMARY KEY,tenant_id TEXT,space_id TEXT,project_id TEXT,mode TEXT,inbox_id TEXT,pod_id TEXT,agentport_agent_id TEXT,agentport_account_id TEXT,owner_user_id TEXT,status TEXT,email_address TEXT,created_at TEXT,updated_at TEXT);`,
    readFileSync(join(__dirname, "../../../infra/migrations/0179_managed_services_control_plane.sql"), "utf8"),
    readFileSync(join(__dirname, "../../../infra/migrations/0007_billing_meters.sql"), "utf8"),
    readFileSync(join(__dirname, "../../../infra/migrations/0032_usage_events_idempotency.sql"), "utf8"),
    readFileSync(join(__dirname, "../../../infra/migrations/0081_workflow_budget_reservations.sql"), "utf8"),
    readFileSync(join(__dirname, "../../../infra/migrations/0333_workflow_reservation_originator.sql"), "utf8"),
    readFileSync(join(__dirname, "../../../infra/migrations/0098_llm_token_reservations.sql"), "utf8"),
    readFileSync(join(__dirname, "../../../infra/migrations/0328_llm_token_reservations_max_charge_micros.sql"), "utf8"),
    readFileSync(join(__dirname, "../../../infra/migrations/0329_llm_token_reservations_project_attribution.sql"), "utf8"),
    readFileSync(join(__dirname, "../../../infra/migrations/0390_reservation_hold_micros.sql"), "utf8"),
    readFileSync(join(__dirname, "../../../infra/migrations/0152_decision_call_reservations.sql"), "utf8"),
    readFileSync(join(__dirname, "../../../infra/migrations/0109_usage_events_v2.sql"), "utf8"),
    readFileSync(join(__dirname, "../../../infra/migrations/0110_workflow_usage_dimensions.sql"), "utf8"),
    readFileSync(join(__dirname, "../../../infra/migrations/0266_extension_installation_workflow_budgets.sql"), "utf8"),
    readFileSync(join(__dirname, "../../../infra/migrations/0281_scheduled_service_billing_attribution.sql"), "utf8"),
    readFileSync(join(__dirname, "../../../infra/migrations/0309_usage_events_metadata.sql"), "utf8"),
    readFileSync(join(__dirname, "../../../infra/migrations/0315_group_llm_billing_attribution.sql"), "utf8"),
    readFileSync(join(__dirname, "../../../infra/migrations/0325_usage_events_micro_usd.sql"), "utf8"),
    readFileSync(join(__dirname, "../../../infra/migrations/0327_usage_events_price_status.sql"), "utf8"),
    readFileSync(join(__dirname, "../../../infra/migrations/0372_provisioner_cleanup_outbox.sql"), "utf8"),
    readFileSync(join(__dirname, "../../../infra/migrations/0330_llm_reservations_payer_attribution.sql"), "utf8"),
    readFileSync(join(__dirname, "../../../infra/migrations/0340_credit_wallet_usage_micros.sql"), "utf8"),
    readFileSync(join(__dirname, "../../../infra/migrations/0343_llm_usage_chain_attribution.sql"), "utf8"),
    readFileSync(join(__dirname, "../../../infra/migrations/0345_usage_quota_daily_rollups.sql"), "utf8"),
    readFileSync(join(__dirname, "../../../infra/migrations/0336_billing_shadow_decisions.sql"), "utf8"),
    readFileSync(join(__dirname, "../../../infra/migrations/0180_managed_service_credit_reservations.sql"), "utf8"),
    readFileSync(join(__dirname, "../../../infra/migrations/0332_managed_service_reservation_originator.sql"), "utf8"),
    readFileSync(join(__dirname, "../../../infra/migrations/0181_managed_service_ownership_and_audit.sql"), "utf8"),
    readFileSync(join(__dirname, "../../../infra/migrations/0182_managed_service_plan_entitlements.sql"), "utf8"),
    readFileSync(join(__dirname, "../../../infra/migrations/0188_managed_service_model_entitlements.sql"), "utf8"),
    readFileSync(join(__dirname, "../../../infra/migrations/0209_managed_service_model_price_contract.sql"), "utf8"),
    readFileSync(join(__dirname, "../../../infra/migrations/0210_managed_model_operation_results.sql"), "utf8"),
    readFileSync(join(__dirname, "../../../infra/migrations/0220_managed_service_operation_quotes.sql"), "utf8"),
    readFileSync(join(__dirname, "../../../infra/migrations/0221_managed_service_exact_prices_and_quote_binding.sql"), "utf8"),
    readFileSync(join(__dirname, "../../../infra/migrations/0192_managed_service_provider_cost_receipts.sql"), "utf8"),
    readFileSync(join(__dirname, "../../../infra/migrations/0194_agentport_scoped_managed_service_spend.sql"), "utf8"),
    readFileSync(join(__dirname, "../../../infra/migrations/0201_managed_service_meter_outbox.sql"), "utf8"),
    readFileSync(join(__dirname, "../../../infra/migrations/0291_managed_offerings_agreements_resources.sql"), "utf8"),
    ...(composed !== undefined ? [readFileSync(join(__dirname, "../../../infra/migrations/0304_managed_service_composed_limits.sql"), "utf8")] : []),
    // Column from migration 0292 (the rest of 0292 recreates Telnyx triggers that need tables this harness does not load).
    `ALTER TABLE managed_service_offerings ADD COLUMN testing_tenant_ids_json TEXT NOT NULL DEFAULT '[]';`,
  ]);
  const quotaValues = new Map<string, string>();
  const queueState: { messages: Array<Record<string, unknown>>; failNext: boolean } = { messages: [], failNext: false };
  const tasks: Promise<unknown>[] = [];
  const env = {
    ENVIRONMENT: "test",
    ...(offeringsMode ? { MANAGED_OFFERINGS_ENABLED: "true" } : {}),
    ...(composed ? { MANAGED_LIMITS_COMPOSED_ENABLED: "true" } : {}),
    PLATFORM_SECRET: secret,
    MANAGED_SERVICES_OPERATOR_SECRET: "operator-test-secret",
    PLATFORM_DB: db,
    ...(shadow ? { SPACES_WORKER: { fetch: async () => Response.json({ plan: { cycle_start: "2026-12-01T00:00:00.000Z",
      cycle_end: "2027-01-01T00:00:00.000Z", included_credits: 1,
      window_credits: { per5h: 1, perDay: 1, perWeek: 1 } } }) } } : {}),
    QUOTA_CACHE: {
      get: async (key: string) => quotaValues.get(key) ?? null,
      put: async (key: string, value: string) => quotaValues.set(key, value),
      delete: async (key: string) => quotaValues.delete(key),
    },
    BILLING_EVENTS: { send: async (message: Record<string, unknown>) => {
      if (queueState.failNext) { queueState.failNext = false; throw new Error("queue_send_failed"); }
      queueState.messages.push(message);
    } },
  };
  const post = async (path: string, body: Record<string, unknown>, authorized = true) => {
    if (offeringsMode && path === "/internal/managed-services/credits/reserve") seedOfferingsForCapabilities(db.db);
    const token = authorized ? await mintInternalToken(secret, "org-a") : "invalid";
    return worker.fetch(new Request(`https://billing.test${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-naelao-tenant-id": "org-a",
        "x-naelao-internal-token": token,
      },
      body: JSON.stringify(body),
    }), env as never, { waitUntil: (task: Promise<unknown>) => tasks.push(task) } as never);
  };
  const operator = async (path: string, body: Record<string, unknown>, key = "operator-test-secret") => worker.fetch(new Request(`https://billing.test${path}`, {
    method: "POST", headers: { "content-type": "application/json", "x-managed-services-operator-key": key, "x-managed-services-operator-id": "operator-1" },
    body: JSON.stringify(body),
  }), env as never, {} as never);
  return { db, post, operator, queueState, env, tasks };
}

function enableAgentMailEntitlement(db: ReturnType<typeof createFakeD1>["db"], planTier = "free") {
  db.prepare(`UPDATE managed_service_capability_versions SET status='verified',verified_by='test-operator',verified_at=datetime('now'),
    valid_until='2099-01-01T00:00:00.000Z',regions_json='["us"]',operations_json='["provision","renew"]',account_modes_json='["naelao_managed"]'
    WHERE provider='agentmail' AND service_id='agentmail' AND version=1`).run();
  for (const operationName of ["provision","renew"]) db.prepare(`INSERT INTO managed_service_plan_entitlements(
    plan_tier,provider,service_id,capability_version,operation_name,region,price_version,max_credits_per_operation,credits_per_operation,max_operations_per_period,status,verified_by,verified_at,valid_until,created_at,updated_at)
    VALUES(?, 'agentmail','agentmail',1,?,'us','agentmail-rental-v1',10000,300,NULL,'active','test-operator',datetime('now'),'2099-01-01T00:00:00.000Z',datetime('now'),datetime('now'))`)
    .run(planTier,operationName);
}

function addAgentMailMandate(db: ReturnType<typeof createFakeD1>["db"], maxCredits = 300, autoRenew = 1) {
  db.prepare(`INSERT INTO managed_service_payer_mandates(id,tenant_id,payer_type,payer_id,mandate_key,authorized_by_user_id,
    operation_scopes_json,max_credits_per_operation,auto_renew,status,created_at,updated_at,agentport_agent_id,max_credits_per_period,period_days)
    VALUES('mandate-agentmail','org-a','organization','org-a','agentmail:agent-a','user-a',?, ?, ?, 'active',datetime('now'),datetime('now'),'agent-a',?,30)`)
    .run(JSON.stringify(["agentmail:agentmail:provision","agentmail:agentmail:renew"]),maxCredits,autoRenew,maxCredits*2);
}

function allowAgentMailPayer(db: ReturnType<typeof createFakeD1>["db"], maxCredits = 300, autoRenew = 1, planTier = "free") {
  enableAgentMailEntitlement(db,planTier);
  addAgentMailMandate(db,maxCredits,autoRenew);
}

describe("unpriced scheduled Knowledge refresh usage receipts", () => {
  it("records one idempotent invocation without enqueueing subscription metering", async () => {
    const h = harness();
    const body = { schema_version: 2, event_type: "knowledge_website_refresh_invocation", quantity: 1,
      unit: "invocations", space_id: "space-a", project_id: "project-a", run_id: "scheduled_" + "a".repeat(48),
      service_identity_id: "scheduled_job:job-1", service_authorization_revision: "2026-11-17T12:00:00.000Z",
      idempotency_key: "knowledge-website-refresh:scheduled_" + "a".repeat(48) };
    const first = await h.post("/billing/usage", body);
    const retry = await h.post("/billing/usage", body);
    expect(first.status).toBe(201);
    expect(retry.status).toBe(200);
    await expect(first.json()).resolves.toMatchObject({ recorded: true });
    await expect(retry.json()).resolves.toMatchObject({ recorded: false, deduplicated: true });
    expect(h.db.db.prepare(`SELECT COUNT(*) AS count FROM usage_events WHERE event_type='knowledge_website_refresh_invocation'`).get())
      .toEqual({ count: 1 });
    expect(h.db.db.prepare(`SELECT payer_kind,cost_credits,charge_micros,price_status,rate_card_version,decision,service_identity_id,service_authorization_revision FROM usage_events
      WHERE event_type='knowledge_website_refresh_invocation'`).get())
      .toEqual({ payer_kind: null, cost_credits: null, charge_micros: 0, price_status: "unpriced", rate_card_version: "naelao-rate-0d8055c2388bc911ebcdc6acff8ccfc220a68d75b42195deca35ba6e613ae502", decision: null,
        service_identity_id: "scheduled_job:job-1", service_authorization_revision: "2026-11-17T12:00:00.000Z" });
    expect(h.queueState.messages).toEqual([]);

    const token = await mintInternalToken(secret, "org-a");
    const summaryResponse = await worker.fetch(new Request("https://billing.test/internal/usage/project-summary?space_id=space-a&project_id=project-a&days=30", {
      headers: { "x-naelao-tenant-id": "org-a", "x-naelao-internal-token": token },
    }), h.env as never, {} as never);
    const summary = await summaryResponse.json() as { event_count: number; unpriced_event_count: number;
      breakdown: Array<{ event_type: string; payer_kind: string; cost_credits: number | null; unpriced_event_count: number }> };
    expect(summary).toMatchObject({ event_count: 1, unpriced_event_count: 1,
      breakdown: [{ event_type: "knowledge_website_refresh_invocation", payer_kind: "unassigned",
        cost_credits: 0, unpriced_event_count: 1 }] });
  });

  it("stores an agent-sent micro-USD charge as-is instead of rebuilding it from credits", async () => {
    const h = harness();
    const reservation = { reservation_id: "run-micros-1:1", run_id: "run-micros-1", space_id: "space-a", estimated_tokens: 50 };
    expect((await h.post("/internal/usage/llm-tokens/reservations/reserve", reservation)).status).toBe(201);
    // An agent call priced from catalog rates: the spec charge is 12 micro-USD, which one credit (10,000 micro-USD) would have overstated.
    const settled = await h.post("/internal/usage/llm-tokens/reservations/settle", { run_id: "run-micros-1",
      actual_tokens: 32, model_id: "openrouter/z-ai/glm-5.3-flash", cost_credits: 1, charge_micros: 12, rate_card_version: "test-v1" });
    expect(settled.status).toBe(200);
    expect(h.db.db.prepare("SELECT charge_micros FROM usage_events WHERE run_id=? AND event_type='llm_tokens'").get(reservation.run_id))
      .toEqual({ charge_micros: 12 });
  });

  it("pins the scheduled identity and job revision from LLM reservation through settlement", async () => {
    const h = harness();
    const reservation = { reservation_id: "run-scheduled-1:1", run_id: "run-scheduled-1", space_id: "space-a",
      estimated_tokens: 50, service_identity_id: "scheduled_job:job-1", service_authorization_revision: "revision-7" };
    expect((await h.post("/internal/usage/llm-tokens/reservations/reserve", reservation)).status).toBe(201);
    expect((await h.post("/internal/usage/llm-tokens/reservations/reserve", { ...reservation,
      service_authorization_revision: "revision-8" })).status).toBe(409);
    const settled = await h.post("/internal/usage/llm-tokens/reservations/settle", { run_id: "run-scheduled-1",
      actual_tokens: 32, model_id: "@cf/test-model", cost_credits: 4, rate_card_version: "test-v1" });
    expect(settled.status).toBe(200);
    expect(h.db.db.prepare("SELECT service_identity_id,service_authorization_revision,status FROM llm_token_reservations WHERE id=?")
      .get(reservation.reservation_id)).toEqual({ service_identity_id: "scheduled_job:job-1", service_authorization_revision: "revision-7", status: "settled" });
    expect(h.db.db.prepare("SELECT service_identity_id,service_authorization_revision,quantity FROM usage_events WHERE run_id=? AND event_type='llm_tokens'")
      .get(reservation.run_id)).toEqual({ service_identity_id: "scheduled_job:job-1", service_authorization_revision: "revision-7", quantity: 32 });
    expect(h.queueState.messages.some(message => JSON.stringify(message).includes("service_identity_id"))).toBe(false);
  });

  it("rejects partial or malformed scheduled-service billing attribution", async () => {
    const h = harness();
    const base = { schema_version: 2, event_type: "infra_credits", quantity: 1, unit: "credits",
      space_id: "space-a", idempotency_key: "scheduled-attribution-invalid" };
    expect((await h.post("/billing/usage", { ...base, service_identity_id: "scheduled_job:job-1" })).status).toBe(400);
    expect((await h.post("/billing/usage", { ...base, service_identity_id: "owner", service_authorization_revision: "r1" })).status).toBe(400);
    expect(h.db.db.prepare("SELECT COUNT(*) AS count FROM usage_events").get()).toEqual({ count: 0 });
  });
});

describe("generic micro-USD usage receipt", () => {
  it("rejects incomplete v2 identity, unsupported units, and unsafe quantities before writes", async () => {
    const h = harness();
    const base = { schema_version: 2, event_type: "storage_bytes_written", quantity: 1, unit: "bytes", space_id: "space-a" };
    expect((await h.post("/billing/usage", base)).status).toBe(400);
    expect((await h.post("/billing/usage", { ...base, idempotency_key: "invalid-unit", unit: "widgets" })).status).toBe(400);
    expect((await h.post("/billing/usage", { ...base, idempotency_key: "unsafe-quantity", quantity: Number.MAX_SAFE_INTEGER + 1 })).status).toBe(400);
    expect(h.db.db.prepare("SELECT COUNT(*) AS count FROM usage_events").get()).toEqual({ count: 0 });
    expect(h.queueState.messages).toEqual([]);
  });

  it("binds tenant identity to HMAC and deduplicates ten concurrent v2 retries", async () => {
    const h = harness();
    const unauthorized = await worker.fetch(new Request("https://billing.test/billing/usage", { method: "POST",
      headers: { "content-type": "application/json", "x-naelao-tenant-id": "org-a", "x-naelao-internal-token": "bad" },
      body: JSON.stringify({ schema_version: 2, event_type: "storage_bytes_written", quantity: 10, unit: "bytes",
        space_id: "space-a", payer_kind: "unknown", org_id: "org-b", idempotency_key: "concurrent-retry" }),
    }), h.env as never, {} as never);
    expect(unauthorized.status).toBe(403);
    const body = { schema_version: 2, event_type: "storage_bytes_written", quantity: 10, unit: "bytes",
      space_id: "space-a", payer_kind: "unknown", org_id: "org-b", idempotency_key: "concurrent-retry" };
    const responses = await Promise.all(Array.from({ length: 10 }, () => h.post("/billing/usage", body)));
    expect(responses.every((response) => response.status === 200 || response.status === 201)).toBe(true);
    expect(h.db.db.prepare("SELECT org_id,COUNT(*) AS count FROM usage_events GROUP BY org_id").all()).toEqual([{ org_id: "org-a", count: 1 }]);
    expect(h.queueState.messages).toHaveLength(1);
    expect((await Promise.all(responses.map((response) => response.json()))).filter((result) => result.recorded === true)).toHaveLength(1);
  });

  it("records every approved-unpriced event type at zero and reports recorded-not-charged totals", async () => {
    const h = harness();
    const eventTypes = ["storage_bytes_written", "storage_bytes_deleted", "connector_calls", "browser_minutes", "browser_snapshots",
      "voice_minutes", "email_sends", "stt_seconds", "tts_characters", "knowledge_website_refresh_invocation", "platform_connector_key"];
    for (const [index, event_type] of eventTypes.entries()) {
      const response = await h.post("/billing/usage", { schema_version: 2, event_type, quantity: 1, unit: "units",
        space_id: "space-a", idempotency_key: `approved-unpriced-${index}` });
      expect(response.status, event_type).toBe(201);
    }
    expect(h.db.db.prepare("SELECT COUNT(*) AS count FROM usage_events WHERE price_status='unpriced' AND charge_micros=0 AND cost_credits IS NULL")
      .get()).toEqual({ count: eventTypes.length });
    const token = await mintInternalToken(secret, "org-a");
    const now = Date.now();
    const from = new Date(now - 86_400_000).toISOString().slice(0, 10);
    const to = new Date(now + 86_400_000).toISOString().slice(0, 10);
    const summary = await worker.fetch(new Request(`https://billing.test/internal/usage/summary?space_id=space-a&from=${from}&to=${to}`, {
      headers: { "x-naelao-tenant-id": "org-a", "x-naelao-internal-token": token },
    }), h.env as never, {} as never);
    expect(summary.status).toBe(200);
    await expect(summary.json()).resolves.toMatchObject({ totals: { events: eventTypes.length, unpriced_events: eventTypes.length, cost_credits: 0 } });
  });

  it("records approved-unpriced generic meters as zero charge micros", async () => {
    const h = harness();
    const response = await h.post("/billing/usage", { schema_version: 2, event_type: "storage_bytes_written", quantity: 512,
      unit: "bytes", space_id: "space-a", payer_kind: "unknown", decision: "allowed", idempotency_key: "storage-unpriced" });
    expect(response.status).toBe(201);
    expect(h.db.db.prepare("SELECT cost_credits,charge_micros,provider_cost_micros,price_status,rate_card_version FROM usage_events WHERE event_type='storage_bytes_written'").get())
      .toEqual({ cost_credits: null, charge_micros: 0, provider_cost_micros: null, price_status: "unpriced", rate_card_version: "naelao-rate-0d8055c2388bc911ebcdc6acff8ccfc220a68d75b42195deca35ba6e613ae502" });
    expect(h.queueState.messages.at(-1)).toMatchObject({ charge_micros: 0, price_status: "unpriced" });
    expect(h.queueState.messages.at(-1)).not.toHaveProperty("cost_credits");
  });

  it("stores canonical micros instead of writing legacy credits and forwards them to metering", async () => {
    const h = harness();
    const response = await h.post("/billing/usage", { schema_version: 2, event_type: "llm_tokens", quantity: 42,
      unit: "tokens", space_id: "space-a", run_id: "run-micros", model_id: "openrouter/example/model",
      provider: "openrouter", cost_credits: 1, charge_micros: 11_500, provider_cost_micros: 10_000,
      payer_kind: "platform", decision: "charged", idempotency_key: "run-micros" });
    expect(response.status).toBe(201);
    expect(h.db.db.prepare("SELECT cost_credits,charge_micros,provider_cost_micros,rate_card_version FROM usage_events WHERE run_id='run-micros'").get())
      .toEqual({ cost_credits: null, charge_micros: 11_500, provider_cost_micros: 10_000,
        rate_card_version: "naelao-rate-0d8055c2388bc911ebcdc6acff8ccfc220a68d75b42195deca35ba6e613ae502" });
    expect(h.queueState.messages.at(-1)).toMatchObject({ charge_micros: 11_500, provider_cost_micros: 10_000,
      rate_card_version: "naelao-rate-0d8055c2388bc911ebcdc6acff8ccfc220a68d75b42195deca35ba6e613ae502" });
    expect(h.queueState.messages.at(-1)).not.toHaveProperty("cost_credits");
  });

  it("converts compatibility credit inputs to micros on new generic rows", async () => {
    const h = harness();
    const response = await h.post("/billing/usage", { schema_version: 2, event_type: "connector_calls", quantity: 1,
      unit: "invocations", space_id: "space-a", cost_credits: 2, rate_card_version: "legacy-compatible-v1",
      payer_kind: "platform", decision: "charged", idempotency_key: "legacy-credit-input" });
    expect(response.status).toBe(201);
    expect(h.db.db.prepare("SELECT cost_credits,charge_micros,provider_cost_micros,price_status FROM usage_events WHERE event_hash IS NOT NULL AND event_type='connector_calls'").get())
      .toMatchObject({ cost_credits: null, charge_micros: 20_000, provider_cost_micros: null, price_status: "priced" });
    expect(h.queueState.messages.at(-1)).toMatchObject({ charge_micros: 20_000, price_status: "priced" });
    expect(h.queueState.messages.at(-1)).not.toHaveProperty("cost_credits");
  });

  it("marks rows priced inside a parent settlement without adding a duplicate charge", async () => {
    const h = harness();
    const response = await h.post("/billing/usage", { schema_version: 2, event_type: "extension_resource_bytes", quantity: 1024,
      unit: "bytes", space_id: "space-a", priced_in_settlement: true,
      rate_card_version: "extension-units-v1", payer_kind: "platform", decision: "charged", idempotency_key: "resource-in-parent" });
    expect(response.status).toBe(201);
    expect(h.db.db.prepare("SELECT cost_credits,charge_micros,price_status FROM usage_events WHERE event_type='extension_resource_bytes'").get())
      .toEqual({ cost_credits: null, charge_micros: null, price_status: "priced" });
  });
});

describe("generic final-price plan usage wallet journal", () => {
  it("journals canonical plan-quota infra rows once across event-hash replay", async () => {
    const h = harness();
    const body = { schema_version: 2, event_type: "infra_credits", quantity: 3, unit: "credits", space_id: "space-a",
      run_id: "agent-run-a", charge_micros: 30_000, provider_cost_micros: 12_000, price_status: "priced",
      payer_kind: "plan_quota", decision: "charged", idempotency_key: "agent-run-a:infra" };
    expect((await h.post("/billing/usage", body)).status).toBe(201);
    expect((await h.post("/billing/usage", body)).status).toBe(200);
    expect(h.db.db.prepare("SELECT usage_event_id,payer_id,charge_micros,provider_cost_micros FROM credit_wallet_usage_ledger").get())
      .toMatchObject({ payer_id: "org-a", charge_micros: 30_000, provider_cost_micros: 12_000 });
    expect(h.db.db.prepare("SELECT COUNT(*) AS count FROM credit_wallet_usage_ledger").get()).toEqual({ count: 1 });
  });
});

describe("owner-scoped delegated worker usage summary", () => {
  it("uses micro-USD charges in project and worker credit displays", async () => {
    const h = harness();
    h.db.db.prepare(`INSERT INTO usage_events(id,org_id,space_id,event_type,quantity,recorded_at,project_id,run_id,payer_kind,charge_micros,provider_cost_micros)
      VALUES('worker-micros','org-a','space-a','llm_tokens',10,datetime('now'),'project-a','worker-micros','platform',11500,10000)`).run();
    const token = await mintInternalToken(secret, "org-a");
    const workerUrl = "https://billing.test/internal/usage/worker-summary?space_id=space-a&project_id=project-a&worker_id=worker-micros";
    const workerResponse = await worker.fetch(new Request(workerUrl, { headers: { "x-naelao-tenant-id": "org-a", "x-naelao-internal-token": token } }), h.env as never, {} as never);
    await expect(workerResponse.json()).resolves.toMatchObject({ workers: [{ worker_id: "worker-micros", cost_credits: 1.15, unpriced_event_count: 0 }] });
    const projectResponse = await worker.fetch(new Request("https://billing.test/internal/usage/project-summary?space_id=space-a&project_id=project-a&days=30",
      { headers: { "x-naelao-tenant-id": "org-a", "x-naelao-internal-token": token } }), h.env as never, {} as never);
    await expect(projectResponse.json()).resolves.toMatchObject({ cost_credits: 1.15, unpriced_event_count: 0,
      breakdown: [{ event_type: "llm_tokens", cost_credits: 1.15, unpriced_event_count: 0 }] });
  });

  it("aggregates exact worker attempt IDs within one tenant, Space and Project", async () => {
    const h = harness();
    const insert = (id: string, space: string, project: string | null, run: string, credits: number | null) =>
      h.db.db.prepare(`INSERT INTO usage_events(id,org_id,space_id,event_type,quantity,project_id,run_id,cost_credits)
        VALUES(?, 'org-a', ?, 'infra_credits', 1, ?, ?, ?)`).run(id, space, project, run, credits);
    insert("w1-a", "space-a", "project-a", "worker-1", 4);
    insert("w1-b", "space-a", "project-a", "worker-1:attempt:2", 6);
    insert("w1-c", "space-a", "project-a", "worker-1:attempt:3", null);
    insert("w2-a", "space-a", "project-b", "worker-1", 99);
    insert("w3-a", "space-b", "project-a", "worker-1", 99);
    insert("prefix", "space-a", "project-a", "worker-10", 100);
    insert("space-run", "space-a", null, "worker-space", 3);
    const token = await mintInternalToken(secret, "org-a");
    const response = await worker.fetch(new Request("https://billing.test/internal/usage/worker-summary?space_id=space-a&project_id=project-a&worker_id=worker-1", {
      headers: { "x-naelao-tenant-id": "org-a", "x-naelao-internal-token": token },
    }), h.env as never, {} as never);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ currency: "internal_credits", provider_invoice: false,
      workers: [{ worker_id: "worker-1", event_count: 3, cost_credits: 10, unpriced_event_count: 1, status: "partially_unpriced" }] });
    const spaceResponse = await worker.fetch(new Request("https://billing.test/internal/usage/worker-summary?space_id=space-a&worker_id=worker-space", {
      headers: { "x-naelao-tenant-id": "org-a", "x-naelao-internal-token": token },
    }), h.env as never, {} as never);
    await expect(spaceResponse.json()).resolves.toMatchObject({ scope: "space", project_id: null,
      workers: [{ worker_id: "worker-space", event_count: 1, cost_credits: 3 }] });
  });

  it("joins namespaced goal worker IDs and treats task underscores literally", async () => {
    const h = harness();
    const workerId = `${"a".repeat(64)}:task_1`;
    const neighborId = `${"a".repeat(64)}:taskX1`;
    const insert = (eventId: string, runId: string, credits: number) => h.db.db.prepare(
      `INSERT INTO usage_events(id,org_id,space_id,event_type,quantity,project_id,run_id,cost_credits)
       VALUES(?, 'org-a', 'space-a', 'infra_credits', 1, 'project-a', ?, ?)`).run(eventId, runId, credits);
    insert("goal-worker-base", workerId, 4);
    insert("goal-worker-attempt", `${workerId}:attempt:2`, 6);
    insert("neighbor-worker-attempt", `${neighborId}:attempt:2`, 500);
    const token = await mintInternalToken(secret, "org-a");
    const query = new URLSearchParams({ space_id: "space-a", project_id: "project-a", worker_id: workerId });
    const response = await worker.fetch(new Request(`https://billing.test/internal/usage/worker-summary?${query}`, {
      headers: { "x-naelao-tenant-id": "org-a", "x-naelao-internal-token": token },
    }), h.env as never, {} as never);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ workers: [
      { worker_id: workerId, event_count: 2, cost_credits: 10, unpriced_event_count: 0 },
    ] });
  });

  it("rejects unbounded or unsafe worker selectors", async () => {
    const h = harness();
    const token = await mintInternalToken(secret, "org-a");
    const response = await worker.fetch(new Request("https://billing.test/internal/usage/worker-summary?space_id=space-a&project_id=project-a&worker_id=worker%25", {
      headers: { "x-naelao-tenant-id": "org-a", "x-naelao-internal-token": token },
    }), h.env as never, {} as never);
    expect(response.status).toBe(400);
  });
});

function createOperation(db: ReturnType<typeof createFakeD1>["db"], input: typeof reservation, region = "us") {
  const quoteId=`msq_${createHash("sha256").update(input.operation_id).digest("hex").slice(0,32)}`;
  (input as typeof reservation & {quote_id?:string;requester_user_id?:string}).quote_id=quoteId;
  (input as typeof reservation & {quote_id?:string;requester_user_id?:string}).requester_user_id="user-a";
  db.prepare(`UPDATE managed_service_plan_entitlements SET credits_per_operation=? WHERE plan_tier='free' AND provider=? AND service_id=? AND operation_name=? AND region=?`)
    .run(input.credits,input.provider,input.service_id,input.operation_name,region);
  db.prepare(`INSERT INTO managed_service_operations(operation_id,tenant_id,space_id,provider,service_id,operation_name,region,capability_version,idempotency_key,request_sha256,status,quote_id,created_at,updated_at)
    VALUES(?,'org-a',? ,?,?,?, ?,1,?,?, 'running',?,datetime('now'),datetime('now'))`)
    .run(input.operation_id,input.space_id,input.provider,input.service_id,input.operation_name,region,input.operation_id,"0".repeat(64),quoteId);
  db.prepare(`INSERT INTO managed_service_operation_quotes(quote_id,tenant_id,space_id,requester_user_id,plan_tier,provider,service_id,operation_name,
      region,capability_version,price_version,credits,request_sha256,status,operation_id,expires_at,consumed_at,created_at)
    VALUES(?,'org-a',?,'user-a','free',?,?,?,?,1,?,?,?,'consumed',?,datetime('now','+3 minutes'),datetime('now'),datetime('now'))`)
    .run(quoteId,input.space_id,input.provider,input.service_id,input.operation_name,region,input.price_version,input.credits,"0".repeat(64),input.operation_id);
}

const reservation = {
  reservation_id: "agentmail-rent-op-a",
  operation_id: "agentmail-op-a",
  space_id: "space-a",
  provider: "agentmail",
  service_id: "agentmail",
  operation_name: "provision",
  region: "us",
  payer_type: "organization",
  payer_id: "org-a",
  requester_user_id: "user-a",
  agentport_agent_id: "agent-a",
  credits: 300,
  price_version: "agentmail-rental-v1",
};

describe.each([false, true])("managed service credit reservations (MANAGED_OFFERINGS_ENABLED=%s)", (flag) => {
  beforeEach(() => { offeringsMode = flag; });
  it("persists a non-blocking plan-window shadow decision for each paid reservation", async () => {
    const h = harness("free", undefined, true);
    allowAgentMailPayer(h.db.db);
    createOperation(h.db.db, reservation);
    const held = await h.post("/internal/managed-services/credits/reserve", reservation);
    expect(held.status).toBe(201);
    await Promise.all(h.tasks);
    expect(h.db.db.prepare("SELECT reservation_id,run_id,would_refuse FROM billing_shadow_decisions").get())
      .toEqual({ reservation_id: reservation.reservation_id, run_id: reservation.operation_id, would_refuse: 1 });
    expect(h.db.db.prepare("SELECT status FROM managed_service_credit_reservations WHERE id=?").get(reservation.reservation_id))
      .toEqual({ status: "held" });
  });

  it("authorizes internal calls, deduplicates holds, retains uncertain outcomes, and settles once", async () => {
    const h = harness();
    allowAgentMailPayer(h.db.db);
    createOperation(h.db.db,reservation);
    const denied = await h.post("/internal/managed-services/credits/reserve", reservation, false);
    expect(denied.status).toBe(403);

    const held = await h.post("/internal/managed-services/credits/reserve", reservation);
    expect(held.status).toBe(201);
    expect(await held.json()).toMatchObject({ reserved: true, status: "held", credits: 300 });
    const duplicate = await h.post("/internal/managed-services/credits/reserve", reservation);
    expect(duplicate.status).toBe(200);
    expect(await duplicate.json()).toMatchObject({ reserved: true, deduplicated: true });

    const uncertain = await h.post("/internal/managed-services/credits/uncertain", { reservation_id: reservation.reservation_id });
    expect(uncertain.status).toBe(200);
    expect(h.db.db.prepare("SELECT status,expires_at FROM managed_service_credit_reservations WHERE id=?").get(reservation.reservation_id)).toEqual({ status: "uncertain", expires_at: null });

    const settled = await h.post("/internal/managed-services/credits/settle", { reservation_id: reservation.reservation_id, credits: 175 });
    expect(settled.status).toBe(200);
    expect(await settled.json()).toMatchObject({ settled: true, credits: 175 });
    const replay = await h.post("/internal/managed-services/credits/settle", { reservation_id: reservation.reservation_id, credits: 175 });
    expect(await replay.json()).toMatchObject({ settled: true, deduplicated: true });
    const resumed = await h.post("/internal/managed-services/credits/reserve", reservation);
    expect(await resumed.json()).toMatchObject({ reserved: true, status: "settled", deduplicated: true });
    const resumedSettlement = await h.post("/internal/managed-services/credits/settle", { reservation_id: reservation.reservation_id, credits: 175 });
    expect(await resumedSettlement.json()).toMatchObject({ settled: true, deduplicated: true });
    expect(h.db.db.prepare("SELECT COUNT(*) AS count FROM usage_events WHERE event_type='infra_credits'").get()).toEqual({ count: 1 });
    expect(h.db.db.prepare("SELECT usage_event_id,payer_kind,payer_id,charge_micros,provider_cost_micros FROM credit_wallet_usage_ledger").get())
      .toEqual({ usage_event_id: `managed-service:org-a:${reservation.reservation_id}`, payer_kind: "space_wallet", payer_id: "org-a", charge_micros: 1_750_000, provider_cost_micros: null });
    expect(h.db.db.prepare("SELECT COUNT(*) AS count FROM credit_wallet_usage_ledger").get()).toEqual({ count: 1 });
    expect(h.db.db.prepare("SELECT quantity,provider,model_id,run_id,payer_kind,decision,payer_id,originator_user_id FROM usage_events WHERE id=?").get(`managed-service:org-a:${reservation.reservation_id}`)).toEqual({
      quantity: 175,
      provider: "agentmail",
      model_id: null,
      run_id: "agentmail-op-a",
      payer_kind: "plan_quota",
      decision: "charged",
      payer_id: "org-a",
      originator_user_id: "user-a",
    });
    expect(h.db.db.prepare("SELECT status,attempt_count FROM managed_service_meter_outbox WHERE event_id=?").get(`managed-service:org-a:${reservation.reservation_id}`))
      .toEqual({ status: "sent", attempt_count: 1 });
    expect(h.queueState.messages).toHaveLength(1);
  });

  it("retries a managed-service meter intent after a queue send failure without settling twice", async () => {
    const h = harness();
    allowAgentMailPayer(h.db.db);
    createOperation(h.db.db,reservation);
    await h.post("/internal/managed-services/credits/reserve", reservation);
    h.queueState.failNext = true;
    const settled = await h.post("/internal/managed-services/credits/settle", { reservation_id: reservation.reservation_id, credits: 175 });
    expect(settled.status).toBe(200);
    expect(h.db.db.prepare("SELECT status,attempt_count,last_error FROM managed_service_meter_outbox WHERE event_id=?")
      .get(`managed-service:org-a:${reservation.reservation_id}`)).toMatchObject({ status: "pending", attempt_count: 1, last_error: "queue_send_failed" });
    expect(h.queueState.messages).toHaveLength(0);

    const retry = await dispatchManagedServiceMeterOutbox(h.env as never, new Date(Date.now() + 10 * 60_000));
    expect(retry).toEqual({ claimed: 1, sent: 1, deferred: 0 });
    expect(h.queueState.messages).toHaveLength(1);
    expect(h.queueState.messages[0]).toMatchObject({ type: "meter", event_id: `managed-service:org-a:${reservation.reservation_id}`, quantity: 175 });
    expect(h.db.db.prepare("SELECT status,attempt_count,last_error FROM managed_service_meter_outbox WHERE event_id=?")
      .get(`managed-service:org-a:${reservation.reservation_id}`)).toMatchObject({ status: "sent", attempt_count: 2, last_error: null });

    const replay = await h.post("/internal/managed-services/credits/settle", { reservation_id: reservation.reservation_id, credits: 175 });
    expect(await replay.json()).toMatchObject({ settled: true, deduplicated: true });
    expect(h.queueState.messages).toHaveLength(1);
  });

  it("counts workflow holds and unresolved managed effects against the same allowance", async () => {
    const h = harness();
    allowAgentMailPayer(h.db.db);
    createOperation(h.db.db,reservation);
    h.db.db.prepare(`INSERT INTO workflow_budget_reservations(id,org_id,space_id,workflow_id,budget_key,credits,status,expires_at)
      VALUES('workflow-a','org-a','space-a','workflow-a','shared',4800,'held',datetime('now','+1 hour'))`).run();
    const overQuotaOperation={...reservation,reservation_id:"agentmail-over-quota",operation_id:"agentmail-over-quota-op",credits:201};
    createOperation(h.db.db,overQuotaOperation);
    const overQuota = await h.post("/internal/managed-services/credits/reserve", overQuotaOperation);
    expect(overQuota.status).toBe(402);

    h.db.db.prepare("UPDATE workflow_budget_reservations SET status='released' WHERE id='workflow-a'").run();
    h.db.db.prepare("UPDATE managed_service_plan_entitlements SET credits_per_operation=300 WHERE operation_name='provision'").run();
    const held = await h.post("/internal/managed-services/credits/reserve", { ...reservation, credits: 300 });
    expect(held.status).toBe(201);
    await h.post("/internal/managed-services/credits/uncertain", { reservation_id: reservation.reservation_id });
    const next={...reservation,reservation_id:"agentmail-rent-op-b",operation_id:"agentmail-op-b",credits:4801};createOperation(h.db.db,next);
    const stillOverQuota = await h.post("/internal/managed-services/credits/reserve", next);
    expect(stillOverQuota.status).toBe(402);
  });

  it("enforces owner-pinned installation monthly ceilings across holds, settlement, replay, and uncertainty", async () => {
    const h = harness();
    const base = { reservation_id: "extension-run-a", workflow_id: "extension-run-a", space_id: "space-a", budget_key: "extension:install-a",
      project_id: "project-a", installation_id: "install-a", installation_budget_credits: 10, installation_budget_revision: 3, originator_user_id: "user-a", credits: 6 };
    const held = await h.post("/internal/workflows/budget/reserve", base);
    expect(held.status).toBe(201);
    expect(await held.json()).toMatchObject({ reserved: true, status: "held", credits: 6,
      installation_budget_credits: 10, installation_budget_revision: 3 });
    expect((await h.post("/internal/workflows/budget/reserve", base)).status).toBe(200);
    expect((await h.post("/internal/workflows/budget/reserve", { ...base, installation_budget_revision: 4 })).status).toBe(409);

    const blockedByHold = await h.post("/internal/workflows/budget/reserve", { ...base,
      reservation_id: "extension-run-b", workflow_id: "extension-run-b", credits: 5 });
    expect(blockedByHold.status).toBe(402);

    // A lost resource result settles the conservative reserved ceiling; later runs see it
    // as settled installation usage, rather than reusing the same capacity.
    const settled = await h.post("/internal/workflows/budget/settle", { reservation_id: base.reservation_id, quantity: 6 });
    expect(settled.status).toBe(200);
    expect(await h.db.prepare("SELECT installation_id,quantity,cost_credits,charge_micros,provider_cost_micros,payer_id,originator_user_id FROM usage_events WHERE run_id=? AND event_type='infra_credits'")
      .bind(base.workflow_id).first()).toMatchObject({ installation_id: "install-a", quantity: 6, cost_credits: null, charge_micros: 60_000, provider_cost_micros: null,
        payer_id: "org-a", originator_user_id: "user-a" });
    expect(await h.db.prepare("SELECT usage_event_id,payer_id,charge_micros,provider_cost_micros FROM credit_wallet_usage_ledger")
      .first()).toEqual({ usage_event_id: `workflow-run:org-a:${base.reservation_id}`, payer_id: "org-a", charge_micros: 60_000, provider_cost_micros: null });
    expect((await h.post("/internal/workflows/budget/settle", { reservation_id: base.reservation_id, quantity: 6 })).status).toBe(200);
    expect(await h.db.prepare("SELECT COUNT(*) AS count FROM credit_wallet_usage_ledger").first()).toEqual({ count: 1 });
    const blockedBySettled = await h.post("/internal/workflows/budget/reserve", { ...base,
      reservation_id: "extension-run-c", workflow_id: "extension-run-c", credits: 5 });
    expect(blockedBySettled.status).toBe(402);

    const otherInstall = await h.post("/internal/workflows/budget/reserve", { ...base,
      reservation_id: "extension-run-other", workflow_id: "extension-run-other", installation_id: "install-b", credits: 10 });
    expect(otherInstall.status).toBe(201);

    // The host's real installation ids are longer than any one id in them.
    const uuid = "0e3090cf-75be-4008-bb60-558b18bca17c";
    const real = `installation:${uuid}:ext_qa_note_83b401:space:${uuid}:project:${uuid}:bound`;
    expect((await h.post("/internal/workflows/budget/reserve", { ...base,
      reservation_id: "extension-run-long", workflow_id: "extension-run-long", installation_id: real })).status).toBe(201);
  });

  it("serializes simultaneous installation budget reservations at the D1 admission boundary", async () => {
    const h = harness();
    const base = { space_id: "space-a", budget_key: "extension:install-race", project_id: "project-a", installation_id: "install-race",
      installation_budget_credits: 10, installation_budget_revision: 1, credits: 6 };
    const results = await Promise.all([
      h.post("/internal/workflows/budget/reserve", { ...base, reservation_id: "extension-race-a", workflow_id: "extension-race-a" }),
      h.post("/internal/workflows/budget/reserve", { ...base, reservation_id: "extension-race-b", workflow_id: "extension-race-b" }),
    ]);
    expect(results.map(response => response.status).sort()).toEqual([201, 402]);
    expect(h.db.db.prepare("SELECT COUNT(*) AS count FROM workflow_budget_reservations WHERE installation_id='install-race' AND status='held'").get())
      .toEqual({ count: 1 });
  });

  it("uses the D1 conditional insert as the concurrency boundary for simultaneous reservations", async () => {
    const h = harness();
    allowAgentMailPayer(h.db.db, 10_000, 1);
    const first = { ...reservation, reservation_id: "agentmail-race-a", operation_id: "agentmail-race-op-a", credits: 3_000 };
    const second = { ...reservation, reservation_id: "agentmail-race-b", operation_id: "agentmail-race-op-b", credits: 3_000 };
    createOperation(h.db.db, first);
    createOperation(h.db.db, second);
    const results = await Promise.all([
      h.post("/internal/managed-services/credits/reserve", first),
      h.post("/internal/managed-services/credits/reserve", second),
    ]);
    expect(results.map(result => result.status).sort()).toEqual([201, 402]);
    expect(h.db.db.prepare("SELECT COUNT(*) AS count FROM managed_service_credit_reservations WHERE status='held'").get()).toEqual({ count: 1 });
    expect(h.db.db.prepare("SELECT SUM(credits) AS total FROM managed_service_credit_reservations WHERE status='held'").get()).toEqual({ total: 3_000 });
  });

  it("enforces the operation-count entitlement atomically and still resumes its own expired hold", async () => {
    const h = harness();
    allowAgentMailPayer(h.db.db, 10_000, 1);
    h.db.db.prepare("UPDATE managed_service_plan_entitlements SET max_operations_per_period=1 WHERE operation_name='provision'").run();
    const first = { ...reservation, reservation_id: "agentmail-count-a", operation_id: "agentmail-count-op-a" };
    const second = { ...reservation, reservation_id: "agentmail-count-b", operation_id: "agentmail-count-op-b" };
    createOperation(h.db.db, first);
    createOperation(h.db.db, second);

    const results = await Promise.all([
      h.post("/internal/managed-services/credits/reserve", first),
      h.post("/internal/managed-services/credits/reserve", second),
    ]);
    expect(results.map(result => result.status).sort()).toEqual([201, 402]);
    expect(h.db.db.prepare("SELECT COUNT(*) AS count FROM managed_service_credit_reservations WHERE operation_name='provision' AND status='held'").get())
      .toEqual({ count: 1 });

    const held = h.db.db.prepare("SELECT id,operation_id FROM managed_service_credit_reservations WHERE operation_name='provision' AND status='held'").get() as {id:string;operation_id:string};
    const admitted = held.operation_id === first.operation_id ? first : second;
    expect((await h.post("/internal/managed-services/credits/reserve", admitted)).status).toBe(200);
    h.db.db.prepare("UPDATE managed_service_credit_reservations SET expires_at=datetime('now','-1 minute') WHERE id=?").run(held.id);
    expect((await h.post("/internal/managed-services/credits/reserve", admitted)).status).toBe(200);
    expect(h.db.db.prepare("SELECT status,expires_at>? AS active FROM managed_service_credit_reservations WHERE id=?").get(new Date().toISOString(),held.id))
      .toEqual({ status: "held", active: 1 });
  });

  it("requires explicit no-effect resolution before releasing an uncertain reservation", async () => {
    const h = harness();
    allowAgentMailPayer(h.db.db);
    createOperation(h.db.db,reservation);
    await h.post("/internal/managed-services/credits/reserve", reservation);
    await h.post("/internal/managed-services/credits/uncertain", { reservation_id: reservation.reservation_id });
    expect((await h.post("/internal/managed-services/credits/release", { reservation_id: reservation.reservation_id })).status).toBe(409);
    const released = await h.post("/internal/managed-services/credits/release", { reservation_id: reservation.reservation_id, outcome: "no_effect" });
    expect(released.status).toBe(200);
    expect(h.db.db.prepare("SELECT status FROM managed_service_credit_reservations WHERE id=?").get(reservation.reservation_id)).toEqual({ status: "released" });
  });

  it("requires an active scoped payer mandate and enforces its per-operation limit", async () => {
    const h = harness();
    enableAgentMailEntitlement(h.db.db);
    createOperation(h.db.db,reservation);
    expect((await h.post("/internal/managed-services/credits/reserve", reservation)).status).toBe(403);
    addAgentMailMandate(h.db.db,200,0);
    expect((await h.post("/internal/managed-services/credits/reserve", reservation)).status).toBe(402);
    h.db.db.prepare("UPDATE managed_service_payer_mandates SET max_credits_per_operation=300").run();
    const renewal={...reservation,reservation_id:"agentmail-rent-renew",operation_id:"agentmail-op-renew",operation_name:"renew"};
    createOperation(h.db.db,renewal);
    expect((await h.post("/internal/managed-services/credits/reserve",renewal)).status).toBe(403);
  });

  it("admits a quote-less AgentMail send only with an admitted operation, entitlement and scoped mandate, and still requires quotes for provision and renew",async()=>{
    const h = harness();
    enableAgentMailEntitlement(h.db.db);
    h.db.db.prepare(`UPDATE managed_service_capability_versions SET operations_json='["provision","renew","send"]' WHERE provider='agentmail' AND service_id='agentmail' AND version=1`).run();
    h.db.db.prepare(`INSERT INTO managed_service_plan_entitlements(
      plan_tier,provider,service_id,capability_version,operation_name,region,price_version,max_credits_per_operation,credits_per_operation,max_operations_per_period,status,verified_by,verified_at,valid_until,created_at,updated_at)
      VALUES('free','agentmail','agentmail',1,'send','us','agentmail-send-v1',50,5,NULL,'active','test-operator',datetime('now'),'2099-01-01T00:00:00.000Z',datetime('now'),datetime('now'))`).run();
    const send = { reservation_id: "agentmail-send-rsv-a", operation_id: "agentmail-send-op-a", space_id: "space-a", provider: "agentmail", service_id: "agentmail",
      operation_name: "send", region: "us", payer_type: "organization", payer_id: "org-a", agentport_agent_id: "agent-a", credits: 5, price_version: "agentmail-send-v1" };
    const mandate = (scopes: string[]) => h.db.db.prepare(`INSERT INTO managed_service_payer_mandates(id,tenant_id,payer_type,payer_id,mandate_key,authorized_by_user_id,
      operation_scopes_json,max_credits_per_operation,auto_renew,status,created_at,updated_at,agentport_agent_id,max_credits_per_period,period_days)
      VALUES('mandate-send','org-a','organization','org-a','agentmail-send:agent-a','user-a',?,50,0,'active',datetime('now'),datetime('now'),'agent-a',10000,30)`).run(JSON.stringify(scopes));
    // No admitted operation row: refused even though price and entitlement exist.
    mandate(["agentmail:agentmail:send"]);
    expect((await h.post("/internal/managed-services/credits/reserve", send)).status).toBe(409);
    h.db.db.prepare(`INSERT INTO managed_service_operations(operation_id,tenant_id,space_id,provider,service_id,operation_name,region,capability_version,idempotency_key,request_sha256,status,created_at,updated_at)
      VALUES(?,'org-a',?,'agentmail','agentmail','send','us',1,?,?, 'running',datetime('now'),datetime('now'))`).run(send.operation_id, send.space_id, send.operation_id, "1".repeat(64));
    const held = await h.post("/internal/managed-services/credits/reserve", send);
    expect(held.status).toBe(201);
    expect(await held.json()).toMatchObject({ reserved: true, status: "held", credits: 5 });
    expect(h.db.db.prepare("SELECT quote_id,credits,status FROM managed_service_credit_reservations WHERE id=?").get(send.reservation_id)).toEqual({ quote_id: null, credits: 5, status: "held" });
    expect((await h.post("/internal/managed-services/credits/reserve", send)).status).toBe(200);
    // A mandate without the send scope refuses.
    h.db.db.prepare("DELETE FROM managed_service_credit_reservations").run();
    h.db.db.prepare(`UPDATE managed_service_payer_mandates SET operation_scopes_json='["agentmail:agentmail:provision"]'`).run();
    expect((await h.post("/internal/managed-services/credits/reserve", send)).status).toBe(403);
    // Provision and renew keep their quote requirement.
    const provision = { ...send, reservation_id: "agentmail-prov-rsv", operation_id: "agentmail-prov-op", operation_name: "provision", credits: 300, price_version: "agentmail-rental-v1" };
    expect((await h.post("/internal/managed-services/credits/reserve", provision)).status).toBe(400);
    const renew = { ...provision, reservation_id: "agentmail-renew-rsv", operation_id: "agentmail-renew-op", operation_name: "renew" };
    expect((await h.post("/internal/managed-services/credits/reserve", renew)).status).toBe(400);
  });

  it("requires an exact AgentMail quote and replays it after active price changes",async()=>{
    const h=harness();allowAgentMailPayer(h.db.db);createOperation(h.db.db,reservation);
    const noQuote=await h.post("/internal/managed-services/credits/reserve",{...reservation,quote_id:undefined,requester_user_id:undefined});
    expect(noQuote.status).toBe(400);
    expect(await noQuote.json()).toMatchObject({error_code:"bad_request"});
    const underpriced=await h.post("/internal/managed-services/credits/reserve",{...reservation,credits:299});
    expect(underpriced.status).toBe(409);
    expect(await underpriced.json()).toMatchObject({error_code:"managed_service_price_conflict"});
    const admitted=await h.post("/internal/managed-services/credits/reserve",reservation);
    expect(admitted.status).toBe(201);
    h.db.db.prepare(`INSERT INTO managed_service_capability_versions(provider,service_id,version,category,operations_json,regions_json,
      account_modes_json,isolation_model,provisioning_json,metering_json,external_effects_json,evidence_json,status,verified_by,verified_at,valid_until,created_at,updated_at)
      SELECT provider,service_id,2,category,operations_json,regions_json,account_modes_json,isolation_model,provisioning_json,metering_json,
        external_effects_json,evidence_json,status,verified_by,verified_at,valid_until,created_at,updated_at
      FROM managed_service_capability_versions WHERE provider='agentmail' AND service_id='agentmail' AND version=1`).run();
    h.db.db.prepare(`UPDATE managed_service_plan_entitlements SET capability_version=2,price_version='agentmail-rental-v3',credits_per_operation=250
      WHERE plan_tier='free' AND provider='agentmail' AND service_id='agentmail' AND operation_name='provision'`).run();
    const replay=await h.post("/internal/managed-services/credits/reserve",reservation);
    expect(replay.status).toBe(200);
    expect(await replay.json()).toMatchObject({reserved:true,status:"held",credits:300,deduplicated:true});
  });

  it("binds reservations to the delegated AgentPort agent and enforces its rolling spend cap", async () => {
    const h = harness();
    allowAgentMailPayer(h.db.db, 300, 1);
    createOperation(h.db.db, reservation);
    const otherAgent = await h.post("/internal/managed-services/credits/reserve", { ...reservation, agentport_agent_id: "agent-b" });
    expect(otherAgent.status).toBe(403);

    const held = await h.post("/internal/managed-services/credits/reserve", reservation);
    expect(held.status).toBe(201);
    expect(h.db.db.prepare("SELECT agentport_agent_id,payer_mandate_id FROM managed_service_credit_reservations WHERE id=?")
      .get(reservation.reservation_id)).toEqual({ agentport_agent_id: "agent-a", payer_mandate_id: "mandate-agentmail" });

    const second = { ...reservation, reservation_id: "agentmail-rent-op-b", operation_id: "agentmail-op-b" };
    createOperation(h.db.db, second);
    expect((await h.post("/internal/managed-services/credits/reserve", second)).status).toBe(201);
    const third = { ...reservation, reservation_id: "agentmail-rent-op-c", operation_id: "agentmail-op-c", credits: 1 };
    createOperation(h.db.db, third);
    const overScopedCap = await h.post("/internal/managed-services/credits/reserve", third);
    expect(overScopedCap.status).toBe(402);
    expect(await overScopedCap.json()).toMatchObject({ error_code: "payer_mandate_period_limit_exceeded", period_days: 30 });
  });

  it("revalidates held operations before reuse and renews an expired hold under both quota guards", async () => {
    const h = harness();
    allowAgentMailPayer(h.db.db, 300, 1);
    createOperation(h.db.db, reservation);
    expect((await h.post("/internal/managed-services/credits/reserve", reservation)).status).toBe(201);
    h.db.db.prepare("UPDATE managed_service_credit_reservations SET expires_at=datetime('now','-1 hour') WHERE id=?").run(reservation.reservation_id);

    const renewed = await h.post("/internal/managed-services/credits/reserve", reservation);
    expect(renewed.status).toBe(200);
    expect(await renewed.json()).toMatchObject({ status: "held", deduplicated: true });
    expect(h.db.db.prepare("SELECT expires_at>? AS active FROM managed_service_credit_reservations WHERE id=?").get(new Date().toISOString(),reservation.reservation_id))
      .toEqual({ active: 1 });

    h.db.db.prepare("UPDATE managed_service_plan_entitlements SET status='disabled' WHERE operation_name='provision'").run();
    const disabledRetry = await h.post("/internal/managed-services/credits/reserve", reservation);
    expect(disabledRetry.status).toBe(403);
    expect(await disabledRetry.json()).toMatchObject({ error_code: "managed_service_not_entitled" });
    h.db.db.prepare("UPDATE managed_service_plan_entitlements SET status='active' WHERE operation_name='provision'").run();
    h.db.db.prepare("UPDATE managed_service_payer_mandates SET status='revoked' WHERE id='mandate-agentmail'").run();
    const revokedRetry = await h.post("/internal/managed-services/credits/reserve", reservation);
    expect(revokedRetry.status).toBe(403);
    expect(await revokedRetry.json()).toMatchObject({ error_code: "payer_mandate_required" });
  });

  it("rechecks a held operation against a subsequently lowered agent spend cap", async () => {
    const h = harness();
    allowAgentMailPayer(h.db.db, 300, 1);
    createOperation(h.db.db, reservation);
    expect((await h.post("/internal/managed-services/credits/reserve", reservation)).status).toBe(201);

    const second = { ...reservation, reservation_id: "agentmail-rent-op-cap", operation_id: "agentmail-op-cap" };
    createOperation(h.db.db, second);
    expect((await h.post("/internal/managed-services/credits/reserve", second)).status).toBe(201);
    h.db.db.prepare("UPDATE managed_service_payer_mandates SET max_credits_per_period=500 WHERE id='mandate-agentmail'").run();

    const retry = await h.post("/internal/managed-services/credits/reserve", reservation);
    expect(retry.status).toBe(402);
    expect(await retry.json()).toMatchObject({ error_code: "payer_mandate_period_limit_exceeded", period_days: 30 });
  });

  it("requires the org plan's active provider, operation, region and price entitlement", async () => {
    const h=harness("free");
    allowAgentMailPayer(h.db.db,300,1,"business");
    createOperation(h.db.db,reservation);
    const denied=await h.post("/internal/managed-services/credits/reserve",reservation);
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({error_code:"managed_service_not_entitled"});
  });

  it("lets only a keyed operator enable an entitlement tied to current verified capability evidence", async () => {
    const h=harness();
    const at=new Date().toISOString(),validUntil=new Date(Date.now()+60*86400_000).toISOString();
    h.db.db.prepare(`UPDATE managed_service_capability_versions SET status='verified',verified_by='operator-1',verified_at=?,valid_until=?,
      regions_json='["us"]',operations_json='["provision"]',account_modes_json='["naelao_managed"]',
      metering_json='{"priceVersion":"agentmail-rental-v1","chargeModel":"monthly-rental"}',evidence_json='[{"url":"https://docs.agentmail.to/messages","checkedAt":"2026-11-11T00:00:00.000Z"}]'
      WHERE provider='agentmail' AND service_id='agentmail' AND version=1`).run(at,validUntil);
    const body={plan_tier:"free",provider:"agentmail",service_id:"agentmail",operation_name:"provision",region:"us",price_version:"agentmail-rental-v1",
      credits_per_operation:240,max_credits_per_operation:300,max_operations_per_period:10,valid_until:validUntil,reason:"Current product and region allowance reviewed for the provider pilot."};
    const missingExact={...body,credits_per_operation:undefined};
    expect((await h.operator("/internal/managed-services/entitlements/verify",missingExact)).status).toBe(400);
    expect((await h.operator("/internal/managed-services/entitlements/verify",{...body,credits_per_operation:301})).status).toBe(400);
    expect((await h.operator("/internal/managed-services/entitlements/verify",body,"wrong")).status).toBe(403);
    const verified=await h.operator("/internal/managed-services/entitlements/verify",body);
    expect(verified.status).toBe(200);
    expect(await verified.json()).toMatchObject({verified:true,planTier:"free",provider:"agentmail",serviceId:"agentmail",operation:"provision",region:"us",creditsPerOperation:240,capabilityVersion:1});
    expect(h.db.db.prepare("SELECT status,price_version,credits_per_operation,max_credits_per_operation,max_operations_per_period,verified_by FROM managed_service_plan_entitlements WHERE plan_tier='free'").get())
      .toMatchObject({status:"active",price_version:"agentmail-rental-v1",credits_per_operation:240,max_credits_per_operation:300,max_operations_per_period:10,verified_by:"operator-1"});
    expect(h.db.db.prepare("SELECT action,actor_id FROM managed_service_entitlement_audit").get()).toMatchObject({action:"verified",actor_id:"operator-1"});
    const disabled=await h.operator("/internal/managed-services/entitlements/disable",{plan_tier:"free",provider:"agentmail",service_id:"agentmail",operation_name:"provision",region:"us",reason:"The subscription allowance is paused for review."});
    expect(disabled.status).toBe(200);
    expect(h.db.db.prepare("SELECT status FROM managed_service_plan_entitlements WHERE plan_tier='free'").get()).toEqual({status:"disabled"});
  });

  it("requires an operator-verified exact model entitlement and records that model in the shared ledger", async () => {
    const h=harness();
    const validUntil=new Date(Date.now()+60*86_400_000).toISOString();
    h.db.db.prepare(`INSERT INTO managed_service_capability_versions(provider,service_id,version,category,operations_json,regions_json,account_modes_json,
      isolation_model,metering_json,evidence_json,status,verified_by,verified_at,valid_until,created_at,updated_at)
      VALUES('higgsfield','higgsfield',1,'generation','["generate"]','["us"]','["naelao_managed"]','operator-scoped-broker',
      '{"priceVersion":"higgsfield-models-v1"}','[{"url":"https://open.higgsfield.ai/quick-start","checkedAt":"2026-11-11T00:00:00.000Z"}]',
      'verified','operator-1',datetime('now'),?,datetime('now'),datetime('now'))`).run(validUntil);
    const entitlement={plan_tier:"free",provider:"higgsfield",service_id:"higgsfield",operation_name:"generate",model_id:"higgsfield/flux-pro",region:"us",
      price_version:"higgsfield-models-v1",credits_per_operation:50,max_output_tokens:1024,max_credits_per_operation:100,max_operations_per_period:4,valid_until:validUntil,
      reason:"Exact model and price were reviewed for the brokered pilot.",evidence:[{url:"https://open.higgsfield.ai/quick-start",checkedAt:"2026-11-11T00:00:00.000Z",note:"Model API contract"}]};
    expect((await h.operator("/internal/managed-services/model-entitlements/verify",entitlement,"wrong")).status).toBe(403);
    const verified=await h.operator("/internal/managed-services/model-entitlements/verify",entitlement);
    expect(verified.status).toBe(200);
    expect(await verified.json()).toMatchObject({verified:true,provider:"higgsfield",modelId:"higgsfield/flux-pro",region:"us",evidenceSha256:expect.stringMatching(/^[a-f0-9]{64}$/)});
    h.db.db.prepare(`INSERT INTO managed_service_payer_mandates(id,tenant_id,payer_type,payer_id,mandate_key,authorized_by_user_id,
      operation_scopes_json,max_credits_per_operation,auto_renew,status,created_at,updated_at,agentport_agent_id,max_credits_per_period,period_days)
      VALUES('mandate-higgsfield','org-a','organization','org-a','project-a','user-a','["higgsfield:higgsfield:generate"]',100,0,'active',datetime('now'),datetime('now'),'agent-a',200,30)`).run();
    const modelOperation={...reservation,quote_id:undefined,requester_user_id:undefined,reservation_id:"higgsfield-model-reservation",operation_id:"higgsfield-model-operation",provider:"higgsfield",
      service_id:"higgsfield",operation_name:"generate",model_id:"higgsfield/flux-pro",credits:50,price_version:"higgsfield-models-v1",payer_mandate_id:"mandate-higgsfield"};
    h.db.db.prepare(`INSERT INTO managed_service_operations(operation_id,tenant_id,space_id,provider,service_id,operation_name,model_id,region,capability_version,
      idempotency_key,request_sha256,status,created_at,updated_at) VALUES(?, 'org-a', ?, 'higgsfield','higgsfield','generate',?,'us',1,?,?,'running',datetime('now'),datetime('now'))`)
      .run(modelOperation.operation_id,modelOperation.space_id,modelOperation.model_id,modelOperation.operation_id,"1".repeat(64));
    const underpriced=await h.post("/internal/managed-services/credits/reserve",{...modelOperation,credits:49,reservation_id:"higgsfield-model-underpriced"});
    expect(underpriced.status).toBe(409);
    expect(await underpriced.json()).toMatchObject({error_code:"managed_service_model_price_conflict"});
    const held=await h.post("/internal/managed-services/credits/reserve",modelOperation);
    expect(held.status).toBe(201);
    const undercharged=await h.post("/internal/managed-services/credits/settle",{reservation_id:modelOperation.reservation_id,credits:37});
    expect(undercharged.status).toBe(409);
    const wrongOperation={...modelOperation,reservation_id:"higgsfield-model-wrong-mandate",operation_id:"higgsfield-model-wrong-operation"};
    h.db.db.prepare(`INSERT INTO managed_service_operations(operation_id,tenant_id,space_id,provider,service_id,operation_name,model_id,region,capability_version,
      idempotency_key,request_sha256,status,created_at,updated_at) VALUES(?, 'org-a', ?, 'higgsfield','higgsfield','generate',?,'us',1,?,?,'running',datetime('now'),datetime('now'))`)
      .run(wrongOperation.operation_id,wrongOperation.space_id,wrongOperation.model_id,wrongOperation.operation_id,"2".repeat(64));
    const wrongMandate=await h.post("/internal/managed-services/credits/reserve",{...wrongOperation,payer_mandate_id:"missing-mandate"});
    expect(wrongMandate.status).toBe(403);
    expect(await wrongMandate.json()).toMatchObject({error_code:"payer_mandate_required"});
    const settled=await h.post("/internal/managed-services/credits/settle",{reservation_id:modelOperation.reservation_id,credits:50});
    expect(settled.status).toBe(200);
    expect(h.db.db.prepare("SELECT model_id,quantity FROM usage_events WHERE id=?").get(`managed-service:org-a:${modelOperation.reservation_id}`))
      .toEqual({model_id:"higgsfield/flux-pro",quantity:50});
    const disabled=await h.operator("/internal/managed-services/model-entitlements/disable",{...entitlement,reason:"Model policy paused after the review."});
    expect(disabled.status).toBe(200);
  });

  it("accepts a documented Cloudflare @cf model ID in operator pricing admission", async () => {
    const h=harness();
    const at=new Date().toISOString(),validUntil=new Date(Date.now()+60*86_400_000).toISOString();
    h.db.db.prepare(`UPDATE managed_service_capability_versions SET status='verified',verified_by='operator-1',verified_at=?,valid_until=?,
      regions_json='["global"]',operations_json='["generate-text"]',account_modes_json='["naelao_managed"]',
      metering_json='{"priceVersion":"cf-llama-fixed-v1"}'
      WHERE provider='cloudflare' AND service_id='workers-ai' AND version=1`).run(at,validUntil);
    const entitlement={plan_tier:"free",provider:"cloudflare",service_id:"workers-ai",operation_name:"generate-text",
      model_id:"@cf/meta/llama-3.1-8b-instruct-fp8",region:"global",price_version:"cf-llama-fixed-v1",credits_per_operation:55,
      max_output_tokens:768,max_credits_per_operation:100,max_operations_per_period:5,valid_until:validUntil,
      reason:"Exact model, provider terms and fixed credit price were reviewed for this gated service.",
      evidence:[{url:"https://developers.cloudflare.com/workers-ai/models/llama-3.1-8b-instruct-fp8/",checkedAt:at,note:"Model API and availability"}]};
    const response=await h.operator("/internal/managed-services/model-entitlements/verify",entitlement);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({verified:true,provider:"cloudflare",modelId:entitlement.model_id,region:"global"});
  });

  it("requires the exact consumed operation quote at the Cloudflare model credit boundary", async () => {
    const h=harness();
    const at=new Date().toISOString(),validUntil=new Date(Date.now()+60*86_400_000).toISOString();
    h.db.db.prepare(`UPDATE managed_service_capability_versions SET status='verified',verified_by='operator-1',verified_at=?,valid_until=?,
      regions_json='["global"]',operations_json='["generate-text"]',account_modes_json='["naelao_managed"]'
      WHERE provider='cloudflare' AND service_id='workers-ai' AND version=1`).run(at,validUntil);
    h.db.db.prepare(`INSERT INTO managed_service_model_entitlements(
      plan_tier,provider,service_id,capability_version,operation_name,model_id,region,price_version,max_credits_per_operation,
      max_operations_per_period,evidence_json,evidence_sha256,status,verified_by,verified_at,valid_until,created_at,updated_at,
      credits_per_operation,max_output_tokens)
      VALUES('free','cloudflare','workers-ai',1,'generate-text','@cf/meta/llama-3.1-8b-instruct-fp8','global','cf-llama-fixed-v1',100,5,
        '[]',?,'active','operator-1',?,?,?, ?,55,768)`)
      .run("a".repeat(64),at,validUntil,at,at);
    h.db.db.prepare(`INSERT INTO managed_service_payer_mandates(id,tenant_id,payer_type,payer_id,mandate_key,authorized_by_user_id,
      operation_scopes_json,max_credits_per_operation,auto_renew,status,created_at,updated_at,max_credits_per_period,period_days)
      VALUES('mandate-model','org-a','organization','org-a','model-op','owner','["cloudflare:workers-ai:generate-text"]',55,0,'active',datetime('now'),datetime('now'),55,30)`).run();
    const quoteId=`msq_${"a".repeat(32)}`,operationId="model-operation-with-quote";
    h.db.db.prepare(`INSERT INTO managed_service_operations(operation_id,tenant_id,space_id,provider,service_id,operation_name,model_id,region,
      capability_version,idempotency_key,request_sha256,status,price_version,quote_id,created_at,updated_at)
      VALUES(?,'org-a','space-a','cloudflare','workers-ai','generate-text','@cf/meta/llama-3.1-8b-instruct-fp8','global',1,?,?,'running','cf-llama-fixed-v1',?,datetime('now'),datetime('now'))`)
      .run(operationId,operationId,"c".repeat(64),quoteId);
    h.db.db.prepare(`INSERT INTO managed_service_operation_quotes(quote_id,tenant_id,space_id,requester_user_id,plan_tier,provider,service_id,
      operation_name,model_id,region,capability_version,price_version,credits,max_output_tokens,status,operation_id,expires_at,consumed_at,created_at)
      VALUES(?,'org-a','space-a','owner','free','cloudflare','workers-ai','generate-text','@cf/meta/llama-3.1-8b-instruct-fp8','global',1,
        'cf-llama-fixed-v1',55,768,'consumed',?,'2099-01-01T00:00:00.000Z',datetime('now'),datetime('now'))`).run(quoteId,operationId);
    const request={reservation_id:"model-reservation",operation_id:operationId,space_id:"space-a",provider:"cloudflare",service_id:"workers-ai",
      operation_name:"generate-text",model_id:"@cf/meta/llama-3.1-8b-instruct-fp8",region:"global",payer_type:"organization",payer_id:"org-a",
      payer_mandate_id:"mandate-model",requester_user_id:"owner",credits:55,price_version:"cf-llama-fixed-v1"};
    const noQuote=await h.post("/internal/managed-services/credits/reserve",request);
    expect(noQuote.status).toBe(400);
    const wrongQuote=await h.post("/internal/managed-services/credits/reserve",{...request,quote_id:`msq_${"b".repeat(32)}`});
    expect(wrongQuote.status).toBe(409);
    expect(await wrongQuote.json()).toMatchObject({error_code:"managed_service_operation_not_admitted"});
    const wrongOwner=await h.post("/internal/managed-services/credits/reserve",{...request,requester_user_id:"other",quote_id:quoteId});
    expect(wrongOwner.status).toBe(409);
    expect(await wrongOwner.json()).toMatchObject({error_code:"managed_service_operation_quote_required"});
    const admitted=await h.post("/internal/managed-services/credits/reserve",{...request,quote_id:quoteId});
    expect(admitted.status).toBe(201);
    expect(h.db.db.prepare("SELECT quote_id,credits,price_version FROM managed_service_credit_reservations WHERE id='model-reservation'").get())
      .toEqual({quote_id:quoteId,credits:55,price_version:"cf-llama-fixed-v1"});
    h.db.db.prepare(`UPDATE managed_service_model_entitlements SET price_version='cf-llama-fixed-v2',credits_per_operation=60
      WHERE plan_tier='free' AND provider='cloudflare' AND service_id='workers-ai' AND model_id=?`).run("@cf/meta/llama-3.1-8b-instruct-fp8");
    const replay=await h.post("/internal/managed-services/credits/reserve",{...request,quote_id:quoteId});
    expect(replay.status).toBe(200);
    expect(await replay.json()).toMatchObject({reserved:true,status:"held",credits:55,deduplicated:true});
  });

  it("imports provider-cost evidence with hashed references, idempotent reconciliation, and separate credit accounting", async () => {
    const h = harness();
    const receipt = {
      provider: "agentmail", serviceId: "agentmail", statementRef: "invoice-nov-2026", receiptRef: "line-1",
      accountRef: "sensitive-provider-account", operationRef: "managed-op-private", usageKind: "email", quantityUnit: "message",
      periodStart: "2026-11-01T00:00:00.000Z", periodEnd: "2026-11-30T23:59:59.999Z", quantityMicros: 1_000_000,
      providerCostMicros: 125_000, currency: "USD", evidenceSha256: "b".repeat(64),
    };
    const payload = { tenant_id: "org-a", space_id: "space-a", project_id: "project-a", receipts: [receipt] };
    expect((await h.operator("/internal/managed-services/provider-cost-receipts/import", payload, "wrong-key")).status).toBe(403);
    const inserted = await h.operator("/internal/managed-services/provider-cost-receipts/import", payload);
    expect(inserted.status).toBe(201);
    expect(await inserted.json()).toEqual({ inserted: 1, replayed: 0, provenance: "operator_imported" });
    const replay = await h.operator("/internal/managed-services/provider-cost-receipts/import", payload);
    expect(await replay.json()).toEqual({ inserted: 0, replayed: 1, provenance: "operator_imported" });

    const row = h.db.db.prepare("SELECT account_ref_hash,operation_ref_hash,provider_cost_micros,currency,provenance FROM managed_service_provider_cost_receipts").get() as Record<string, unknown>;
    expect(row).toMatchObject({ provider_cost_micros: 125_000, currency: "USD", provenance: "operator_imported" });
    expect(JSON.stringify(row)).not.toContain("sensitive-provider-account");
    expect(JSON.stringify(row)).not.toContain("managed-op-private");
    const conflict = await h.operator("/internal/managed-services/provider-cost-receipts/import", {
      ...payload, receipts: [{ ...receipt, providerCostMicros: 130_000 }],
    });
    expect(conflict.status).toBe(409);

    const summary = await h.operator("/internal/managed-services/provider-cost-receipts/summary", {
      tenant_id: "org-a", space_id: "space-a", provider: "agentmail", service_id: "agentmail",
      period_start: receipt.periodStart, period_end: receipt.periodEnd, currency: "USD",
    });
    expect(await summary.json()).toMatchObject({ provenance: "operator_imported", usage: [{ serviceId: "agentmail", kind: "email", providerCostMicros: 125_000 }] });
    expect(h.db.db.prepare("SELECT COUNT(*) AS count FROM managed_service_credit_reservations").get()).toEqual({ count: 0 });
  });
});

// MS-29: provider-neutral reserve admission. Everything below uses a fictional provider ("acme") whose only
// presence is offering, agreement, capability and entitlement rows: no billing code names it.
describe("offering-driven reserve admission (MANAGED_OFFERINGS_ENABLED=true)", () => {
  beforeEach(() => { offeringsMode = true; });
  const acmeBase = { reservation_id: "acme-rsv", operation_id: "acme-op", space_id: "space-a", provider: "acme", service_id: "acme-svc",
    operation_name: "run", region: "us", payer_type: "organization", payer_id: "org-a", agentport_agent_id: "agent-a", credits: 40, price_version: "acme-v1" };

  function acme(db: ReturnType<typeof createFakeD1>["db"], opts: { quotePolicy?: string; offeringStatus?: string; agreementStatus?: string; capabilityStatus?: string; operations?: string[] } = {}) {
    const operations = opts.operations ?? ["run", "provision"];
    db.prepare(`INSERT INTO managed_service_capability_versions(provider,service_id,version,category,operations_json,regions_json,account_modes_json,
      isolation_model,metering_json,evidence_json,status,verified_by,verified_at,valid_until,created_at,updated_at)
      VALUES('acme','acme-svc',1,'model',?, '["us"]','["naelao_managed"]','operator-scoped-broker','{}','[]',?, 'test-operator',datetime('now'),'2099-01-01T00:00:00.000Z',datetime('now'),datetime('now'))`)
      .run(JSON.stringify(operations), opts.capabilityStatus ?? "verified");
    db.prepare(`INSERT INTO managed_service_offerings(id,provider,service_id,capability_version,resource_type,category,display_name,access_modes_json,strategies_json,
      regions_json,configuration_schema_json,charge_components_json,quote_policy,data_handling_json,preference_rank,status,created_at,updated_at)
      VALUES('offering-acme','acme','acme-svc',1,'resource','model','Acme','["managed"]','["managed_master"]','["us"]','{}','[]',?, '{}',100,?,1,1)`)
      .run(opts.quotePolicy ?? "none", opts.offeringStatus ?? "available");
    db.prepare(`INSERT INTO managed_service_commercial_agreements(id,provider,agreement_type,permitted_offering_ids_json,permits_managed_provisioning,
      permits_master_account_distribution,permits_subaccount_distribution,permits_shared_resources,permitted_regions_json,effective_from,expires_at,
      verification_status,approved_by,approved_at,created_at,updated_at)
      VALUES('agreement-acme','acme','standard_terms','["offering-acme"]',1,1,0,0,'["us"]',0,NULL,?, 'test-operator',1,1,1)`).run(opts.agreementStatus ?? "approved");
    for (const operationName of operations) db.prepare(`INSERT INTO managed_service_plan_entitlements(
      plan_tier,provider,service_id,capability_version,operation_name,region,price_version,max_credits_per_operation,credits_per_operation,max_operations_per_period,status,verified_by,verified_at,valid_until,created_at,updated_at)
      VALUES('free','acme','acme-svc',1,?,'us','acme-v1',1000,40,NULL,'active','test-operator',datetime('now'),'2099-01-01T00:00:00.000Z',datetime('now'),datetime('now'))`).run(operationName);
    db.prepare(`INSERT INTO managed_service_payer_mandates(id,tenant_id,payer_type,payer_id,mandate_key,authorized_by_user_id,
      operation_scopes_json,max_credits_per_operation,auto_renew,status,created_at,updated_at,agentport_agent_id,max_credits_per_period,period_days)
      VALUES('mandate-acme','org-a','organization','org-a','acme:agent-a','user-a',?,1000,1,'active',datetime('now'),datetime('now'),'agent-a',2000,30)`)
      .run(JSON.stringify(operations.map((operationName) => `acme:acme-svc:${operationName}`)));
  }
  const operationFor = (db: ReturnType<typeof createFakeD1>["db"], operationName: string, operationId: string) =>
    db.prepare(`INSERT INTO managed_service_operations(operation_id,tenant_id,space_id,provider,service_id,operation_name,region,capability_version,idempotency_key,request_sha256,status,created_at,updated_at)
      VALUES(?,'org-a','space-a','acme','acme-svc',?,'us',1,?,?, 'running',datetime('now'),datetime('now'))`).run(operationId, operationName, operationId, "1".repeat(64));

  it("reserves for a new provider with no billing code change when quote_policy is none", async () => {
    const h = harness();
    acme(h.db.db);
    operationFor(h.db.db, "run", "acme-op");
    const response = await h.post("/internal/managed-services/credits/reserve", acmeBase);
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ reserved: true, status: "held", credits: 40 });
  });

  it("replays an existing reservation before admission, but still admits a new reservation", async () => {
    const h = harness();
    acme(h.db.db);
    operationFor(h.db.db, "run", "acme-op");
    operationFor(h.db.db, "run", "acme-op-2");
    const first = await h.post("/internal/managed-services/credits/reserve", acmeBase);
    expect(first.status).toBe(201);
    h.db.db.prepare("UPDATE managed_service_offerings SET status='disabled' WHERE id='offering-acme'").run();
    const replay = await h.post("/internal/managed-services/credits/reserve", acmeBase);
    expect(replay.status).toBe(200);
    expect(await replay.json()).toMatchObject({ reserved: true, reservation_id: "acme-rsv", status: "held", credits: 40, deduplicated: true });
    const fresh = await h.post("/internal/managed-services/credits/reserve", { ...acmeBase, reservation_id: "acme-rsv-2", operation_id: "acme-op-2" });
    expect(fresh.status).toBe(403);
    expect(await fresh.json()).toEqual({ error_code: "offering_unavailable" });
    // a replay with a different scope is not a replay: it is admitted (and refused) like a new request
    expect((await h.post("/internal/managed-services/credits/reserve", { ...acmeBase, space_id: "space-b" })).status).toBe(403);
  });

  it("derives the quote requirement from quote_policy: always, required_for_recurring and none", async () => {
    for (const [policy, runNeedsQuote, provisionNeedsQuote] of [["always", true, true], ["required_for_recurring", false, true], ["none", false, false]] as const) {
      const h = harness();
      acme(h.db.db, { quotePolicy: policy });
      operationFor(h.db.db, "run", "acme-op");
      operationFor(h.db.db, "provision", "acme-prov-op");
      const run = await h.post("/internal/managed-services/credits/reserve", acmeBase);
      expect(run.status, `${policy} run`).toBe(runNeedsQuote ? 400 : 201);
      const provision = await h.post("/internal/managed-services/credits/reserve", { ...acmeBase, reservation_id: "acme-prov-rsv", operation_id: "acme-prov-op", operation_name: "provision" });
      expect(provision.status, `${policy} provision`).toBe(provisionNeedsQuote ? 400 : 201);
    }
  });

  it("validates a required quote exactly as before for a new provider", async () => {
    const h = harness();
    acme(h.db.db, { quotePolicy: "always" });
    operationFor(h.db.db, "run", "acme-op");
    const quoteId = `msq_${"d".repeat(32)}`;
    h.db.db.prepare(`UPDATE managed_service_operations SET quote_id=? WHERE operation_id='acme-op'`).run(quoteId);
    h.db.db.prepare(`INSERT INTO managed_service_operation_quotes(quote_id,tenant_id,space_id,requester_user_id,plan_tier,provider,service_id,operation_name,
      region,capability_version,price_version,credits,status,operation_id,expires_at,consumed_at,created_at)
      VALUES(?,'org-a','space-a','user-a','free','acme','acme-svc','run','us',1,'acme-v1',40,'consumed','acme-op','2099-01-01T00:00:00.000Z',datetime('now'),datetime('now'))`).run(quoteId);
    const request = { ...acmeBase, quote_id: quoteId, requester_user_id: "user-a" };
    const wrongOwner = await h.post("/internal/managed-services/credits/reserve", { ...request, requester_user_id: "user-b" });
    expect(wrongOwner.status).toBe(409);
    expect(await wrongOwner.json()).toMatchObject({ error_code: "managed_service_operation_quote_required" });
    expect((await h.post("/internal/managed-services/credits/reserve", request)).status).toBe(201);
  });

  it("refuses closed with the admission error code for each unavailable case", async () => {
    const cases: Array<[string, Parameters<typeof acme>[1] | null, string]> = [
      ["no offering", null, "offering_unavailable"],
      ["draft offering", { offeringStatus: "draft" }, "offering_unavailable"],
      ["unverified capability", { capabilityStatus: "draft" }, "capability_unsupported"],
      ["operation outside the capability", { operations: ["provision"] }, "capability_unsupported"],
      ["revoked agreement", { agreementStatus: "revoked" }, "provider_not_approved"],
      ["unapproved agreement", { agreementStatus: "under_review" }, "provider_not_approved"],
    ];
    for (const [label, opts, errorCode] of cases) {
      const h = harness();
      if (opts) acme(h.db.db, opts);
      const response = await h.post("/internal/managed-services/credits/reserve", acmeBase);
      expect(response.status, label).toBe(403);
      expect(await response.json(), label).toEqual({ error_code: errorCode });
      expect(h.db.db.prepare("SELECT COUNT(*) AS count FROM managed_service_credit_reservations").get(), label).toEqual({ count: 0 });
    }
  });

  it("refuses an expired agreement and an unadmitted region, and leaves malformed requests to the normal 400", async () => {
    const h = harness();
    acme(h.db.db);
    operationFor(h.db.db, "run", "acme-op");
    h.db.db.prepare("UPDATE managed_service_commercial_agreements SET expires_at=1 WHERE id='agreement-acme'").run();
    const expired = await h.post("/internal/managed-services/credits/reserve", acmeBase);
    expect(expired.status).toBe(403);
    expect(await expired.json()).toEqual({ error_code: "provider_not_approved" });
    h.db.db.prepare("UPDATE managed_service_commercial_agreements SET expires_at=NULL WHERE id='agreement-acme'").run();
    expect((await h.post("/internal/managed-services/credits/reserve", { ...acmeBase, region: "eu" })).status).toBe(403);
    const malformed = await h.post("/internal/managed-services/credits/reserve", { ...acmeBase, provider: "Bad Provider" });
    expect(malformed.status).toBe(400);
  });

  it("keeps the flag-on reserve path free of provider string literals", () => {
    const forbidden = /agentmail|workers-ai|cloudflare|higgsfield|telnyx/i;
    const policySource = readFileSync(join(__dirname, "managed-reserve-policy.ts"), "utf8");
    const flagOn = policySource.slice(policySource.indexOf("export const RESERVE_STRATEGY_CANDIDATES"), policySource.indexOf("/** Flag-off rules"));
    expect(flagOn.length).toBeGreaterThan(500);
    expect(flagOn).not.toMatch(forbidden);
    const index = readFileSync(join(__dirname, "index.ts"), "utf8");
    const start = index.indexOf('app.post("/internal/managed-services/credits/reserve"');
    const route = index.slice(start, index.indexOf("\napp.", start + 10));
    expect(route.length).toBeGreaterThan(5000);
    expect(route).toContain("MANAGED_OFFERINGS_ENABLED");
    expect(route).not.toMatch(forbidden);
  });
});

// MS-39: composed spending-limit admission (MANAGED_LIMITS_COMPOSED_ENABLED).
describe("composed spending limits (MANAGED_LIMITS_COMPOSED_ENABLED)", () => {
  type Limit = { kind: string; scope_key: string; headroom_credits: number };
  const reserveOp = (h: ReturnType<typeof harness>, n: string, credits: number, composed_limits?: Limit[]) => {
    const input = { ...reservation, reservation_id: `c-res-${n}`, operation_id: `c-op-${n}`, credits };
    createOperation(h.db.db, input);
    return { input, send: () => h.post("/internal/managed-services/credits/reserve", { ...input, ...(composed_limits ? { composed_limits } : {}) }) };
  };
  const reserve = async (h: ReturnType<typeof harness>, n: string, credits: number, limits?: Limit[]) => {
    const response = await reserveOp(h, n, credits, limits).send();
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  };
  const heldTotal = (h: ReturnType<typeof harness>) => (h.db.db.prepare(
    "SELECT COALESCE(SUM(credits),0) AS total FROM managed_service_credit_reservations WHERE status='held'").get() as { total: number }).total;

  it("plan allowance binds alone", async () => {
    const h = harness("free", true);
    allowAgentMailPayer(h.db.db, 10_000, 1);
    expect((await reserve(h, "p1", 3_000)).status).toBe(201);
    expect(await reserve(h, "p2", 3_000)).toMatchObject({ status: 402, body: { error_code: "budget_exceeded", limit_kind: "plan_allowance", remaining_credits: 2_000 } });
  });

  it("mandate per-operation limit binds alone", async () => {
    const h = harness("free", true);
    allowAgentMailPayer(h.db.db, 300, 1);
    expect(await reserve(h, "m1", 400)).toMatchObject({ status: 402, body: { error_code: "budget_exceeded", limit_kind: "mandate_per_operation", legacy_error_code: "payer_mandate_limit_exceeded" } });
  });

  it("mandate period limit binds alone", async () => {
    const h = harness("free", true);
    allowAgentMailPayer(h.db.db, 300, 1);
    expect((await reserve(h, "d1", 300)).status).toBe(201);
    expect((await reserve(h, "d2", 300)).status).toBe(201);
    expect(await reserve(h, "d3", 300)).toMatchObject({ status: 402, body: { error_code: "budget_exceeded", limit_kind: "mandate_period", remaining_credits: 0, period_days: 30 } });
  });

  it("entitlement per-operation limit binds alone", async () => {
    const h = harness("free", true);
    allowAgentMailPayer(h.db.db, 10_000, 1);
    h.db.db.prepare("UPDATE managed_service_plan_entitlements SET max_credits_per_operation=200").run();
    expect(await reserve(h, "e1", 300)).toMatchObject({ status: 402, body: { error_code: "budget_exceeded", limit_kind: "entitlement_per_operation", remaining_credits: 200 } });
  });

  it.each(["per_install", "per_goal", "project_spend", "grant_max_spend"])("externally owned %s limit binds alone", async (kind) => {
    const h = harness("free", true);
    allowAgentMailPayer(h.db.db, 10_000, 1);
    const limits = [{ kind, scope_key: "scope-1", headroom_credits: 500 }];
    expect((await reserve(h, "x1", 300, limits)).status).toBe(201);
    expect(await reserve(h, "x2", 300, limits)).toMatchObject({ status: 402, body: { error_code: "budget_exceeded", limit_kind: kind, remaining_credits: 200 } });
    // A different scope key is a different limit.
    expect((await reserve(h, "x3", 300, [{ kind, scope_key: "scope-2", headroom_credits: 500 }])).status).toBe(201);
    // Billing counts settled spend, not the held amount.
    const first = h.db.db.prepare("SELECT id FROM managed_service_credit_reservations WHERE operation_id='c-op-x1'").get() as { id: string };
    expect((await h.post("/internal/managed-services/credits/settle", { reservation_id: first.id, credits: 100 })).status).toBe(200);
    expect((await reserve(h, "x4", 300, limits)).status).toBe(201);
    expect(effectiveLimit([{ kind: "plan_allowance", remaining: 9 }, { kind: "per_goal", remaining: 4 }, { kind: "mandate_period", remaining: null }])).toEqual({ kind: "per_goal", remaining: 4 });
  });

  it("the smallest of several composed limits binds", async () => {
    const h = harness("free", true);
    allowAgentMailPayer(h.db.db, 10_000, 1);
    const limits = [{ kind: "per_goal", scope_key: "g", headroom_credits: 400 }, { kind: "project_spend", scope_key: "p", headroom_credits: 250 }];
    expect((await reserve(h, "s1", 200, limits)).status).toBe(201);
    expect(await reserve(h, "s2", 100, limits)).toMatchObject({ status: 402, body: { limit_kind: "project_spend", remaining_credits: 50 } });
    expect((await reserve(h, "s3", 50, limits)).status).toBe(201);
    expect(await reserve(h, "s4", 1, limits)).toMatchObject({ status: 402, body: { limit_kind: "project_spend", remaining_credits: 0 } });
  });

  it("parallel reserves never exceed the smallest limit", async () => {
    const external = harness("free", true);
    allowAgentMailPayer(external.db.db, 10_000, 1);
    const limits = [{ kind: "per_install", scope_key: "i", headroom_credits: 250 }, { kind: "per_goal", scope_key: "g", headroom_credits: 900 }];
    const ops = Array.from({ length: 8 }, (_, i) => reserveOp(external, `par-${i}`, 100, limits));
    const results = await Promise.all(ops.map(op => op.send()));
    expect(results.filter(r => r.status === 201)).toHaveLength(2);
    expect(results.filter(r => r.status === 402)).toHaveLength(6);
    for (const r of results.filter(x => x.status === 402)) expect(await r.json()).toMatchObject({ limit_kind: "per_install" });
    expect(heldTotal(external)).toBe(200);

    const period = harness("free", true);
    allowAgentMailPayer(period.db.db, 100, 1);
    period.db.db.prepare("UPDATE managed_service_payer_mandates SET max_credits_per_period=300").run();
    const periodOps = Array.from({ length: 8 }, (_, i) => reserveOp(period, `perd-${i}`, 100));
    const periodResults = await Promise.all(periodOps.map(op => op.send()));
    expect(periodResults.filter(r => r.status === 201)).toHaveLength(3);
    expect(heldTotal(period)).toBe(300);

    const plan = harness("free", true);
    allowAgentMailPayer(plan.db.db, 10_000, 1);
    plan.db.db.prepare("UPDATE managed_service_payer_mandates SET max_credits_per_period=1000000").run();
    const planOps = Array.from({ length: 6 }, (_, i) => reserveOp(plan, `plan-${i}`, 1_500));
    const planResults = await Promise.all(planOps.map(op => op.send()));
    expect(planResults.filter(r => r.status === 201)).toHaveLength(3);
    expect(heldTotal(plan)).toBeLessThanOrEqual(5_000);
  });

  it("an expired hold cannot be renewed past an external limit", async () => {
    const h = harness("free", true);
    allowAgentMailPayer(h.db.db, 10_000, 1);
    const limits = [{ kind: "per_goal", scope_key: "g", headroom_credits: 500 }];
    const first = reserveOp(h, "r1", 300, limits);
    expect((await first.send()).status).toBe(201);
    h.db.db.prepare("UPDATE managed_service_credit_reservations SET expires_at=datetime('now','-1 minute') WHERE operation_id='c-op-r1'").run();
    expect((await reserve(h, "r2", 300, limits)).status).toBe(201);
    const renewed = await first.send();
    expect(renewed.status).toBe(402);
    expect(await renewed.json()).toMatchObject({ error_code: "budget_exceeded", limit_kind: "per_goal" });
  });

  it("chunked reservation stops at the limit", async () => {
    const h = harness("free", true);
    allowAgentMailPayer(h.db.db, 10_000, 1);
    const limits = [{ kind: "per_goal", scope_key: "voice", headroom_credits: 250 }];
    const result = await reserveIncrementally({
      maxTotalCredits: 0, creditsPerSecond: 1,
      reserveChunk: async ({ index, credits }) => (await reserve(h, `chunk-${index}`, credits, limits)).status === 201,
    });
    expect(result).toMatchObject({ stoppedBy: "refused", reservedCredits: 200 });
    expect(result.chunks).toEqual([{ index: 0, credits: 100, seconds: 100 }, { index: 1, credits: 100, seconds: 100 }]);
    expect(heldTotal(h)).toBe(200);
    expect(chunkSize(0.1, null)).toEqual({ credits: 30, seconds: 300 });
    expect(chunkSize(5, null)).toEqual({ credits: 100, seconds: 20 });
    expect(chunkSize(1, 40)).toEqual({ credits: 40, seconds: 40 });
    const capped = await reserveIncrementally({ maxTotalCredits: 150, creditsPerSecond: 1, reserveChunk: async () => true });
    expect(capped).toMatchObject({ stoppedBy: "cap_reached", reservedCredits: 150 });
    const finished = await reserveIncrementally({ maxTotalCredits: 0, creditsPerSecond: 1, reserveChunk: async () => true, usageFinished: ({ index }) => index === 1 });
    expect(finished).toMatchObject({ stoppedBy: "finished", reservedCredits: 200 });
  });

  it("rejects malformed composed limits when the flag is on", async () => {
    const h = harness("free", true);
    allowAgentMailPayer(h.db.db, 10_000, 1);
    const bad = [[{ kind: "per_goal", scope_key: "g", headroom_credits: -1 }], [{ kind: "unknown", scope_key: "g", headroom_credits: 1 }],
      [{ kind: "per_goal", scope_key: "g", headroom_credits: 1 }, { kind: "per_goal", scope_key: "h", headroom_credits: 1 }]];
    for (const [i, limits] of bad.entries()) expect((await reserve(h, `bad-${i}`, 100, limits)).status).toBe(400);
  });

  it("flag off is unchanged: limits ignored, legacy codes, no column needed", async () => {
    const h = harness();
    allowAgentMailPayer(h.db.db, 300, 1);
    const tight = [{ kind: "per_goal", scope_key: "g", headroom_credits: 100 }];
    expect((await reserve(h, "o1", 300, tight)).status).toBe(201);
    expect((await reserve(h, "o2", 300, tight)).status).toBe(201);
    expect(await reserve(h, "o3", 300, tight)).toMatchObject({ status: 402, body: { error_code: "payer_mandate_period_limit_exceeded" } });
    expect(await reserve(h, "o4", 400)).toMatchObject({ status: 402, body: { error_code: "payer_mandate_limit_exceeded" } });
    const withColumn = harness("free", false);
    allowAgentMailPayer(withColumn.db.db, 300, 1);
    expect((await reserve(withColumn, "o5", 300, tight)).status).toBe(201);
    expect(withColumn.db.db.prepare("SELECT composed_limits_json AS v FROM managed_service_credit_reservations").get()).toEqual({ v: null });
  });
});
