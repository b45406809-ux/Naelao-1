// 11.G12: checkout, subscription and payment events reach the audit log.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { certifyStateDeltaArtifact } from "../../../packages/security/src/marketplace-conformance.js";
import { createFakeD1 } from "../../../tests/stubs/d1-sqlite.js";
import { sqliteD1, PLATFORM_SCHEMA } from "../../spaces/src/sqlite-d1-test-helpers.js";
import { recordBillingEvent, recordCheckoutStarted } from "./billing-audit.js";
import { handleLemonSqueezyWebhook, type LemonSqueezyEnv } from "./lemon-squeezy.js";

function setup() {
  return sqliteD1(PLATFORM_SCHEMA + `CREATE TABLE products (id TEXT, tenant_id TEXT); INSERT INTO products VALUES ('prod','t1');`);
}
const rows = (db: ReturnType<typeof setup>["db"]) =>
  db.prepare("SELECT tenant_id, actor_id, actor_type, event_type, resource_type, resource_id, event_data FROM audit_log ORDER BY event_type").all() as Array<Record<string, unknown>>;
const event = (type: string, metadata: Record<string, unknown>) =>
  ({ type, provider: "whop", providerEventId: "ev1", subscriptionId: "sub1", metadata }) as never;

describe("billing audit", () => {
  it("records a webhook once, against the organisation or the product account", async () => {
    const { db, platform } = setup();
    const org = event("payment.failed", { kind: "platform_plan", org_id: "t1", plan: "growth" });
    await recordBillingEvent(platform, org);
    await recordBillingEvent(platform, org);
    await recordBillingEvent(platform, event("subscription.cancelled", { kind: "product_user_plan", product_id: "prod", end_user_id: "alex", plan: "business" }));
    expect(rows(db)).toEqual([
      expect.objectContaining({ tenant_id: "t1", actor_type: "system", actor_id: null, event_type: "billing_payment_failed", resource_type: "org", resource_id: "t1" }),
      expect.objectContaining({ tenant_id: "t1", event_type: "billing_subscription_cancelled", resource_type: "product_user", resource_id: "alex" }),
    ]);
    expect(String(rows(db)[0]!.event_data)).not.toContain("sub1");
  });

  it("records who started a checkout", async () => {
    const { db, platform } = setup();
    await recordCheckoutStarted(platform, { tenantId: "t1", actorId: "alex", resourceType: "product_user", resourceId: "alex", plan: "growth" });
    expect(rows(db)).toEqual([expect.objectContaining({ actor_id: "alex", event_type: "billing_checkout_started", event_data: '{"plan":"growth"}' })]);
  });

  it("never fails the payment path when the log cannot be written", async () => {
    await expect(recordBillingEvent({ prepare: () => { throw new Error("down"); } } as never,
      event("payment.success", { kind: "platform_plan", org_id: "t1", plan: "growth" }))).resolves.toBeUndefined();
  });
});

const MIGRATIONS = ["0003_spaces.sql", "0005_audit.sql", "0021_space_members.sql", "0026_marketplace.sql", "0033_reseller_accounts.sql", "0035_commerce.sql",
  "0050_webhook_idempotency.sql", "0052_webhook_idempotency_event_type.sql", "0061_reseller_ledger_kind.sql", "0078_template_subscriptions.sql",
  "0079_fde_graduation.sql", "0083_marketplace_conformance_receipts.sql", "0084_marketplace_forks.sql", "0086_developer_settlement.sql",
  "0088_fde_royalty_events.sql", "0089_marketplace_license_sales.sql", "0090_marketplace_license_overpayments.sql", "0091_template_royalty_provider_refs.sql",
  "0092_marketplace_template_subscriptions.sql", "0226_marketplace_license_refund_cases.sql", "0244_marketplace_purchase_price_snapshots.sql",
  "0251_marketplace_template_subscription_refunds.sql", "0355_audit_log_writer_columns.sql"];

async function marketplace() {
  const db = createFakeD1(MIGRATIONS.map((name) => readFileSync(new URL(`../../../infra/migrations/${name}`, import.meta.url), "utf8")));
  const artifact = { id: "blueprint-1", projects: [] };
  const suite = { fixtures: Array.from({ length: 50 }, (_, i) => ({ id: `f${i}`, input: {}, seed: {}, assertions: [], expectedFiles: {} })) };
  const certificate = await certifyStateDeltaArtifact(artifact, suite, { runner: "naelao-state-delta-v1", passed: 50, total: 50, securityViolations: 0, tokensUsed: 0, maximumCostUpperBoundUsd: 0.025, diagnostics: [] }, "platform-secret", "seller");
  db.db.prepare(`INSERT INTO marketplace_listings (id,space_type_id,tenant_id,developer_user_id,author_name,name,description,category,pricing,pricing_model,price_cents,ls_license_variant_id,conformance_artifact_json,conformance_certificate_json,status)
    VALUES ('listing','blueprint-1','seller','developer','Developer','Blueprint','Description','other','paid','fixed_license',4900,'variant',?,?,'published')`)
    .run(JSON.stringify(artifact), JSON.stringify(certificate));
  db.db.exec(`INSERT INTO spaces (id,tenant_id,spacetype_id,name) VALUES ('space-1','buyer','type-1','Buyer space');
    INSERT INTO template_subscriptions (id,space_id,template_id,marketplace_listing_id,developer_user_id,attribution_channel,status,pioneer_eligible)
    VALUES ('sub-1','space-1','template-1','listing','developer','MARKETPLACE_ORGANIC','paused',0)`);
  const env = { LEMON_SQUEEZY_WEBHOOK_SECRET: "whsec", PLATFORM_SECRET: "platform-secret", PLATFORM_DB: db as unknown as D1Database } as LemonSqueezyEnv;
  const deliver = async (eventName: string, custom: Record<string, string>, id: string, attributes: Record<string, unknown>) => {
    const body = JSON.stringify({ meta: { event_name: eventName, custom_data: custom }, data: { id, attributes: { currency: "USD", custom_data: custom, ...attributes } } });
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode("whsec"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const signature = [...new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)))].map((b) => b.toString(16).padStart(2, "0")).join("");
    const response = await handleLemonSqueezyWebhook(new Request("https://billing.test/webhooks/lemon-squeezy", { method: "POST", headers: { "X-Signature": signature }, body }), env);
    expect(response.status).toBe(200);
  };
  const logged = () => db.db.prepare("SELECT tenant_id, event_type, resource_type, resource_id, event_data FROM audit_log ORDER BY rowid").all() as Array<Record<string, unknown>>;
  return { deliver, logged };
}

describe("11.G12 template and marketplace payments", () => {
  const license = { spaceId: "buyer", kind: "marketplace_license", listing_id: "listing", buyer_tenant_id: "buyer" };
  const sub = { spaceId: "space-1", kind: "template_subscription", template_subscription_id: "sub-1" };

  it("records a license purchase, a second charge and a refund against the buyer's organisation", async () => {
    const { deliver, logged } = await marketplace();
    const order = { total: 4900, variant_id: "variant" };
    await deliver("order_created", license, "order-1", order);
    await deliver("order_created", license, "order-1", order);
    await deliver("order_created", license, "order-2", order);
    await deliver("order_refunded", license, "order-1", { total: 4900, refunded_amount: 4900 });
    const row = { tenant_id: "buyer", resource_type: "org", resource_id: "buyer", event_data: "{}" };
    expect(logged()).toEqual([
      { ...row, event_type: "billing_template_purchased" },
      { ...row, event_type: "billing_template_charged_twice" },
      { ...row, event_type: "billing_template_refunded" },
    ]);
  });

  it("records template subscription payments and refunds against the Space", async () => {
    const { deliver, logged } = await marketplace();
    await deliver("subscription_payment_success", sub, "res", { subscription_id: "ls-sub", order_id: "o1", total: 2000 });
    await deliver("subscription_payment_refunded", sub, "res", { subscription_id: "ls-sub", order_id: "o1", total: 2000, refunded_amount: 2000 });
    const row = { tenant_id: "buyer", resource_type: "space", resource_id: "space-1", event_data: "{}" };
    expect(logged()).toEqual([
      { ...row, event_type: "billing_template_payment" },
      { ...row, event_type: "billing_template_payment_refunded" },
    ]);
  });
});
