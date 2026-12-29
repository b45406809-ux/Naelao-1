import { describe, expect, it } from "vitest";
import { alertDelivery, amountIn, amountText, attachmentsIn, costLines, messageIn, messagesIn } from "./services";

describe("outside services", () => {
  it("finds messages and attachments wherever a service puts them", () => {
    expect(messagesIn({ data: { items: [{ id: 1 }, null, "x"] } })).toEqual([{ id: 1 }]);
    expect(messagesIn("nothing")).toEqual([]);
    expect(messageIn({ result: { message: { id: "m" } } })).toEqual({ id: "m" });
    expect(attachmentsIn({ data: { attachments: [{ id: "a" }] } })).toEqual([{ id: "a" }]);
  });
  it("adds costs per service and joins the alert to them", () => {
    const board = { providerCosts30d: [{ provider: "agentmail", serviceId: "agentmail", usageKind: "a", currency: "USD", providerCostMicros: 5, receiptCount: 1, provenance: "operator_imported" as const }, { provider: "agentmail", serviceId: "agentmail", usageKind: "b", currency: "USD", providerCostMicros: 7, receiptCount: 1, provenance: "operator_imported" as const }],
      decisionModelCosts30d: [{ provider: "openrouter" as const, modelId: "m", currency: "USD" as const, providerCostMicros: 3, receiptCount: 1, evidenceSource: "openrouter_response" as const }],
      providerCostBudgets30d: [{ provider: "agentmail", serviceId: "agentmail", provenance: "operator_imported" as const, currency: "USD", limitProviderCostMicros: 10, updatedAt: "", observedProviderCostMicros: 12, thresholdReached: true, emailAlertsEnabled: true }] };
    expect(costLines(board)).toMatchObject([{ provider: "agentmail", spent: 12, limit: 10, reached: true, email: true }, { provider: "openrouter", spent: 3, limit: null }]);
  });
  it("reads amounts exactly", () => {
    expect(amountIn("12.5")).toBe(12_500_000);
    expect(amountIn("0.000001")).toBe(1);
    expect(amountText(12_500_000)).toBe("12.5");
    for (const bad of ["0", "-1", "1e3", "1.1234567", "1000001", ""]) expect(amountIn(bad)).toBeNull();
  });
  it("says how an alert reached the person", () => expect(alertDelivery({ pushDeliveryStatus: "delivered", emailDeliveryStatus: null })).toBe("Shown in your browser"));
});
