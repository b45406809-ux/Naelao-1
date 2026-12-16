import { describe, expect, it } from "vitest";
import { compareStructuredLimits, evaluateStructuredLimits, type StructuredLimits } from "../../packages/security/src/structured-limits.js";

// D14-14 structured limits evaluator and tighten/loosen direction (owner decision 6).
// Spec: docs/specs/naelao-master-spec.md line 3600 (limits a job may not exceed), line 5707 (D14-14),
// and line 3685 (D14.M1.5 direction classifier). Evidence level: unit, pure functions.
const LIMITS: StructuredLimits = {
  maxSpendPerRunMicros: 5_000_000,
  allowedActions: ["mail.draft", "mail.send"],
  deniedActions: ["mail.delete"],
  recipientAllowlist: ["owner@example.invalid"],
  maxMessagesPerRun: 3,
};

describe("D14-14 evaluateStructuredLimits", () => {
  it("allows an action inside every limit", () => {
    expect(evaluateStructuredLimits(LIMITS, { name: "mail.send", spendMicros: 1_000, recipient: "owner@example.invalid", messagesSentThisRun: 0 })).toEqual({ allowed: true });
  });

  it("denies an action that is not granted, and a denied action even when granted", () => {
    expect(evaluateStructuredLimits(LIMITS, { name: "stripe.charge" })).toEqual({ allowed: false, code: "action_not_granted" });
    const both = { ...LIMITS, allowedActions: ["mail.delete"] };
    expect(evaluateStructuredLimits(both, { name: "mail.delete" })).toEqual({ allowed: false, code: "action_denied" });
  });

  it("denies spend over the per-run cap, and spend that cannot be measured against a cap", () => {
    expect(evaluateStructuredLimits(LIMITS, { name: "mail.send", spendMicros: 5_000_001 })).toEqual({ allowed: false, code: "spend_over_limit" });
    expect(evaluateStructuredLimits(LIMITS, { name: "mail.send", recipient: "owner@example.invalid", messagesSentThisRun: 0 })).toEqual({ allowed: false, code: "spend_unknown" });
  });

  it("denies a recipient outside the allowlist, case-sensitively, and a missing recipient", () => {
    expect(evaluateStructuredLimits(LIMITS, { name: "mail.send", spendMicros: 0, recipient: "other@example.invalid" })).toEqual({ allowed: false, code: "recipient_not_allowed" });
    expect(evaluateStructuredLimits(LIMITS, { name: "mail.send", spendMicros: 0 })).toEqual({ allowed: false, code: "recipient_not_allowed" });
  });

  it("denies once the per-run message count is reached", () => {
    expect(evaluateStructuredLimits(LIMITS, { name: "mail.send", spendMicros: 0, recipient: "owner@example.invalid", messagesSentThisRun: 3 })).toEqual({ allowed: false, code: "message_limit_reached" });
  });

  it("fails closed on malformed limits", () => {
    expect(evaluateStructuredLimits({ maxMessagesPerRun: Number.NaN }, { name: "mail.send" })).toEqual({ allowed: false, code: "limit_invalid" });
    expect(evaluateStructuredLimits({ maxSpendPerRunMicros: -1 }, { name: "mail.send", spendMicros: 0 })).toEqual({ allowed: false, code: "limit_invalid" });
  });
});

describe("D14-14 compareStructuredLimits (tighten or loosen)", () => {
  it("a lower cap or a smaller allowed set is a tighten", () => {
    expect(compareStructuredLimits(LIMITS, { ...LIMITS, maxSpendPerRunMicros: 1_000_000 })).toBe("tighten");
    expect(compareStructuredLimits(LIMITS, { ...LIMITS, allowedActions: ["mail.draft"] })).toBe("tighten");
    expect(compareStructuredLimits(LIMITS, { ...LIMITS, deniedActions: ["mail.delete", "mail.send"] })).toBe("tighten");
  });

  it("a higher cap or dropped restriction is a loosen", () => {
    expect(compareStructuredLimits(LIMITS, { ...LIMITS, maxMessagesPerRun: 10 })).toBe("loosen");
    expect(compareStructuredLimits(LIMITS, { ...LIMITS, recipientAllowlist: undefined })).toBe("loosen");
  });

  it("a change in both directions is mixed, and no change is neutral", () => {
    expect(compareStructuredLimits(LIMITS, { ...LIMITS, maxSpendPerRunMicros: 1, maxMessagesPerRun: 10 })).toBe("mixed");
    expect(compareStructuredLimits(LIMITS, { ...LIMITS })).toBe("neutral");
  });

  it("swapping the arguments turns a tighten into a loosen (property over a fixed grid)", () => {
    const grid: StructuredLimits[] = [];
    for (const spend of [undefined, 1_000_000, 5_000_000])
      for (const messages of [undefined, 1, 3])
        for (const allowed of [undefined, ["mail.draft"], ["mail.draft", "mail.send"]])
          grid.push({ maxSpendPerRunMicros: spend, maxMessagesPerRun: messages, allowedActions: allowed });
    for (const a of grid) for (const b of grid) {
      const forward = compareStructuredLimits(a, b);
      if (forward === "tighten") expect(compareStructuredLimits(b, a)).toBe("loosen");
      if (forward === "loosen") expect(compareStructuredLimits(b, a)).toBe("tighten");
    }
  });
});
