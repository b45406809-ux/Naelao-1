import { describe, expect, it } from "vitest";
import { auditSentence, type AuditEvent } from "./api/audit";

const say = (event_type: string, detail: AuditEvent["detail"] = {}) =>
  auditSentence({ id: "e", category: "billing", event_type, actor_id: null, at: "2026-12-16T10:00:00.000Z", detail }, (id) => id);

describe("activity log sentences", () => {
  it("says plainly what happened with approvals and payments", () => {
    expect([say("approval_approved"), say("approval_rejected"), say("approval_answered")])
      .toEqual(["A request was approved", "A request was refused", "A bot's question was answered"]);
    expect([say("billing_checkout_started", { plan: "growth" }), say("billing_payment_success", { plan: "growth" }), say("billing_payment_failed", { plan: "business" }),
      say("billing_subscription_created", { plan: "growth" }), say("billing_subscription_cancelled", { plan: "growth" })]).toEqual([
      "Checkout opened for the growth plan", "Payment received for the growth plan", "Payment failed for the business plan",
      "growth plan subscription started", "growth plan subscription cancelled"]);
  });
});
