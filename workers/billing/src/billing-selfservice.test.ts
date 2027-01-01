// 11.G1: the billing routes the plan page uses. Nothing here calls a payment provider.
import { afterEach, describe, expect, it, vi } from "vitest";
import { mintInternalToken } from "@naelao/http";
import { createFakeD1 } from "../../../tests/stubs/d1-sqlite";
import billing from "./index.js";

const SECRET = "selfservice-secret";
const SCHEMA = [
  `CREATE TABLE billing_plan_purchase_receipts(provider TEXT,provider_event_id TEXT,purchase_scope TEXT,org_id TEXT,product_id TEXT,end_user_id TEXT,plan_tier TEXT,amount_cents INTEGER,currency TEXT,provider_event_at TEXT,recorded_at TEXT)`,
  `CREATE TABLE products(id TEXT,tenant_id TEXT,status TEXT)`,
  `CREATE TABLE product_end_users(product_space_id TEXT,end_user_id TEXT,deleted_at TEXT,suspended_at TEXT)`,
  `CREATE TABLE product_user_subscriptions(product_id TEXT,end_user_id TEXT,provider TEXT,provider_customer_id TEXT)`,
];
afterEach(() => vi.unstubAllGlobals());

const call = (path: string, env: Record<string, unknown>, init: RequestInit = {}) =>
  billing.fetch(new Request(`http://billing${path}`, init), { PLATFORM_SECRET: SECRET, ENVIRONMENT: "staging", ...env } as never, { waitUntil() {} } as never);
const as = (role: string, tenant = "org-a") => ({ "x-naelao-tenant-id": tenant, "x-naelao-role": role });

describe("billing self-service", () => {
  it("says whether payments are switched on", async () => {
    const off = await (await call("/billing/plans", {})).json() as { payments_enabled: boolean };
    expect(off.payments_enabled).toBe(false);
    const on = await (await call("/billing/plans", { LEMON_SQUEEZY_API_KEY: "k", LEMON_SQUEEZY_STORE_ID: "1", LEMON_SQUEEZY_GROWTH_VARIANT_ID: "2" })).json() as { payments_enabled: boolean };
    expect(on.payments_enabled).toBe(true);
    const whop = await (await call("/billing/plans", { WHOP_API_KEY: "k", WHOP_BUSINESS_PLAN_ID: "p" })).json() as { payments_enabled: boolean };
    expect(whop.payments_enabled).toBe(true);
  });

  it("lists only this account's own invoices, to owners and admins", async () => {
    const d1 = createFakeD1(SCHEMA);
    d1.db.exec(`INSERT INTO billing_plan_purchase_receipts VALUES
      ('lemon_squeezy','e1','platform_plan','org-a',NULL,NULL,'growth',2900,'USD','2026-11-01T00:00:00Z','2026-11-01 00:00:01'),
      ('lemon_squeezy','e2','platform_plan','org-b',NULL,NULL,'growth',2900,'USD','2026-11-02T00:00:00Z','2026-11-02 00:00:01'),
      ('whop','e3','product_user_plan',NULL,'p','u','growth',100,'USD',NULL,'2026-11-03 00:00:01')`);
    expect((await call("/billing/invoices", { PLATFORM_DB: d1 }, { headers: as("member") })).status).toBe(403);
    const response = await call("/billing/invoices", { PLATFORM_DB: d1 }, { headers: as("owner") });
    expect(await response.json()).toEqual({ data: [{ provider: "lemon_squeezy", plan_tier: "growth", amount_cents: 2900, currency: "USD", paid_at: "2026-11-01T00:00:00Z" }], has_more: false });
  });

  it("gives a product user the card page only when the provider is set up", async () => {
    const d1 = createFakeD1(SCHEMA);
    d1.db.exec(`INSERT INTO products VALUES('p','org-a','active'); INSERT INTO product_end_users VALUES('p','u',NULL,NULL),('p','v',NULL,NULL);
      INSERT INTO product_user_subscriptions VALUES('p','u','lemon_squeezy','cust-1')`);
    const portal = async (endUser: string, env: Record<string, unknown>) => call("/internal/product-user-portal", { PLATFORM_DB: d1, ...env }, {
      method: "POST", body: JSON.stringify({ product_id: "p", end_user_id: endUser }),
      headers: { "content-type": "application/json", "x-naelao-tenant-id": "org-a", "x-naelao-internal-token": await mintInternalToken(SECRET, "org-a") } });
    const network = vi.fn(async () => Response.json({ data: { attributes: { urls: { customer_portal: "https://store.example/portal" } } } }));
    vi.stubGlobal("fetch", network);
    expect((await portal("u", {})).status).toBe(503);
    expect((await portal("v", { LEMON_SQUEEZY_API_KEY: "k" })).status).toBe(404);
    expect(network).not.toHaveBeenCalled();
    expect(await (await portal("u", { LEMON_SQUEEZY_API_KEY: "k" })).json()).toEqual({ portal_url: "https://store.example/portal" });
  });
});
