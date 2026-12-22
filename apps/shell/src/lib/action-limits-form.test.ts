import { describe, expect, it } from "vitest";
import { formFromLimits, limitsFromForm } from "./action-limits-form";

const empty = formFromLimits({});

describe("action limits form", () => {
  it("leaves empty fields unlimited and keeps a saved value through a round trip", () => {
    expect(limitsFromForm(empty, "UTC")).toEqual({});
    const saved = { maxAmountMinor: 4999, currency: "USD", maxMessagesPerDay: 0, domainsAllowlist: ["x.test"], quietHours: { start: "22:00", end: "07:00", timeZone: "UTC" } };
    expect(limitsFromForm(formFromLimits(saved), "UTC")).toEqual(saved);
  });
  it("refuses values it cannot read", () => {
    expect(limitsFromForm({ ...empty, amount: "fifty" }, "UTC")).toContain("largest payment");
    expect(limitsFromForm({ ...empty, quietStart: "22:00" }, "UTC")).toContain("both");
  });
});
