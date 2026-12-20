import { describe, expect, it } from "vitest";
import { budgetDenialReply } from "./budget-denial.js";

describe("group budget refusal text", () => {
  const estimate = { model: "openrouter/example/model", estimatedInputTokens: 1200, maxOutputTokens: 500, estimatedCredits: 4 };

  it("shows an estimated maximum and directs callers to private plan usage", () => {
    const reply = budgetDenialReply("plan_token_quota_reached", estimate);
    expect(reply.action).toBe("answer");
    expect(reply.text).toContain("Estimated maximum hold: 4 credits");
    expect(reply.text).toContain("1200 estimated input tokens");
    expect(reply.text).toContain("send a shorter message");
    expect(reply.text).toContain("start a new chat");
    expect(reply.text).toContain("Usage page");
    expect(reply.text).toContain("Nothing was sent to the model");
    expect(reply.text).not.toContain("balance");
  });

  it("does not expose the bot owner's cap balance in a group refusal", () => {
    const reply = budgetDenialReply("project_spend_cap_reached", estimate);
    expect(reply.action).toBe("answer");
    expect(reply.text).toContain("Ask the bot owner to review the cap");
    expect(reply.text).toContain("No inference was sent");
    expect(reply.text).not.toContain("spent");
    expect(reply.text).not.toContain("balance");
  });

  it("keeps provider-specific internal denial codes generic", () => {
    expect(budgetDenialReply("billing_backend_unavailable", estimate).text).toContain("I couldn't run this request");
  });
});
