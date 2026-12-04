import { describe, expect, it } from "vitest";
import { denialReason } from "./budget-denial.js";

describe("group budget refusal text", () => {
  const estimate = { model: "openrouter/example/model", estimatedInputTokens: 1200, maxOutputTokens: 500, estimatedCredits: 4 };

  it("shows an estimated maximum and directs callers to private plan usage", () => {
    const reason = denialReason("plan_token_quota_reached", estimate);
    expect(reason).toContain("Estimated maximum hold: 4 credits");
    expect(reason).toContain("1200 estimated input tokens");
    expect(reason).toContain("Check plan usage privately");
    expect(reason).not.toContain("balance");
  });

  it("does not expose the bot owner's cap balance in a group refusal", () => {
    const reason = denialReason("project_spend_cap_reached", estimate);
    expect(reason).toContain("Ask the bot owner to review the cap");
    expect(reason).not.toContain("spent");
    expect(reason).not.toContain("balance");
  });

  it("keeps provider-specific internal denial codes generic", () => {
    expect(denialReason("billing_backend_unavailable", estimate)).toBe("billing_backend_unavailable: inference refused");
  });
});
