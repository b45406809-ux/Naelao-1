// 11.G12: checkout, subscription and payment events reach the audit log.
import { describe, expect, it } from "vitest";
import { sqliteD1, PLATFORM_SCHEMA } from "../../spaces/src/sqlite-d1-test-helpers.js";
import { recordBillingEvent, recordCheckoutStarted } from "./billing-audit.js";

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
