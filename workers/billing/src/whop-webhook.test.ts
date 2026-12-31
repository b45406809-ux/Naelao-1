// Whop v1 webhooks for Naelao's own plans, end to end against SQLite. Nothing here calls Whop.
import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createFakeD1 } from "../../../tests/stubs/d1-sqlite";
import billing from "./index.js";

const SECRET = "ws_test_secret";
const SCHEMA = [
  "CREATE TABLE processed_webhook_events (provider TEXT NOT NULL, event_id TEXT NOT NULL, event_type TEXT NOT NULL DEFAULT '', PRIMARY KEY (provider, event_id, event_type))",
  `CREATE TABLE subscriptions(id TEXT, org_id TEXT UNIQUE, plan_tier TEXT, status TEXT, ls_customer_id TEXT, ls_subscription_id TEXT,
    whop_customer_id TEXT, whop_subscription_id TEXT, current_period_end TEXT, billing_provider TEXT, provider_event_at TEXT, created_at TEXT, updated_at TEXT)`,
  "CREATE TABLE orgs(id TEXT PRIMARY KEY, plan_tier TEXT)",
  `CREATE TABLE billing_plan_purchase_receipts(provider TEXT,provider_event_id TEXT,purchase_scope TEXT,org_id TEXT,product_id TEXT,end_user_id TEXT,
    plan_tier TEXT,subscription_id TEXT,provider_variant_id TEXT,amount_cents INTEGER,currency TEXT,provider_event_at TEXT,UNIQUE(provider,provider_event_id))`,
  "CREATE TABLE products(id TEXT, tenant_id TEXT, status TEXT)",
  "CREATE TABLE product_end_users(product_space_id TEXT, end_user_id TEXT, deleted_at TEXT, suspended_at TEXT)",
  `CREATE TABLE product_user_subscriptions(product_id TEXT,end_user_id TEXT,plan_tier TEXT,status TEXT,provider TEXT,provider_customer_id TEXT,
    provider_subscription_id TEXT,current_period_end TEXT,provider_event_at TEXT,updated_at TEXT,PRIMARY KEY(product_id,end_user_id))`,
];

function setup() {
  const d1 = createFakeD1(SCHEMA);
  d1.db.exec("INSERT INTO orgs VALUES('org-a','free'); INSERT INTO products VALUES('p','org-a','active'); INSERT INTO product_end_users VALUES('p','u',NULL,NULL)");
  const send = async (msg: string, type: string, at: string, data: object, secret = SECRET) => {
    const body = JSON.stringify({ id: msg, type, api_version: "v1", timestamp: at, data });
    const ts = Math.floor(Date.now() / 1000);
    const response = await billing.fetch(new Request("http://billing/webhooks/whop-platform-plan", { method: "POST", body, headers: {
      "webhook-id": msg, "webhook-timestamp": String(ts),
      "webhook-signature": `v1,${createHmac("sha256", secret).update(`${msg}.${ts}.${body}`).digest("base64")}`,
    } }), { PLATFORM_DB: d1, PLATFORM_SECRET: "s", WHOP_PLATFORM_PLAN_WEBHOOK_SECRET: SECRET } as never, { waitUntil() {} } as never);
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  };
  const row = (sql: string) => d1.db.prepare(sql).get() as Record<string, unknown> | undefined;
  return { send, row };
}

const org = { kind: "platform_plan", org_id: "org-a", plan: "growth" };
const member = (id: string, metadata: object = org) => ({ id, member_id: "mber_1", variant_id: "plan_g", status: "active", current_period_end: "2027-01-30T00:00:00Z", metadata });
const payment = (membership: string) => ({ id: "pay_1", membership_id: membership, member_id: "mber_1", variant_id: "plan_g", status: "paid",
  total: { amount: "29.00", currency: "usd", decimals: 2 }, metadata: org });
const orgRow = "SELECT s.status, s.whop_subscription_id AS sub, s.current_period_end AS ends, o.plan_tier FROM subscriptions s JOIN orgs o ON o.id=s.org_id";

describe("Whop v1 webhook", () => {
  it("activates, records the payment once and drops to free on deactivation", async () => {
    const { send, row } = setup();
    await send("msg_1", "membership.activated", "2026-12-30T10:00:00Z", member("mem_1"));
    await send("msg_2", "payment.succeeded", "2026-12-30T10:00:05Z", payment("mem_1"));
    expect((await send("msg_2", "payment.succeeded", "2026-12-30T10:00:05Z", payment("mem_1"))).body).toEqual({ ok: true, duplicate: true });
    expect(row("SELECT COUNT(*) AS n, SUM(amount_cents) AS total FROM billing_plan_purchase_receipts")).toEqual({ n: 1, total: 2900 });
    expect(row(orgRow)).toEqual({ status: "active", sub: "mem_1", ends: "2027-01-30T00:00:00Z", plan_tier: "growth" });
    await send("msg_3", "membership.deactivated", "2027-01-30T10:00:00Z", member("mem_1"));
    expect(row(orgRow)).toMatchObject({ status: "expired", plan_tier: "free" });
  });

  it("keeps a replacement membership when the old one is deactivated", async () => {
    const { send, row } = setup();
    const user = { kind: "product_user_plan", product_id: "p", end_user_id: "u", plan: "growth" };
    for (const [prefix, metadata] of [["o", org], ["u", user]] as const) {
      await send(`${prefix}1`, "membership.activated", "2026-12-30T10:00:00Z", member("mem_1", metadata));
      await send(`${prefix}2`, "membership.activated", "2026-12-30T11:00:00Z", member("mem_2", metadata));
      await send(`${prefix}3`, "membership.deactivated", "2026-12-30T12:00:00Z", member("mem_1", metadata));
    }
    expect(row(orgRow)).toMatchObject({ status: "active", sub: "mem_2", plan_tier: "growth" });
    expect(row("SELECT status, plan_tier, provider_subscription_id AS sub FROM product_user_subscriptions"))
      .toEqual({ status: "active", plan_tier: "growth", sub: "mem_2" });
  });

  it("rejects a wrong signature and changes nothing", async () => {
    const { send, row } = setup();
    expect((await send("msg_1", "membership.activated", "2026-12-30T10:00:00Z", member("mem_1"), "ws_wrong")).status).toBe(401);
    expect(row(orgRow)).toBeUndefined();
  });
});
