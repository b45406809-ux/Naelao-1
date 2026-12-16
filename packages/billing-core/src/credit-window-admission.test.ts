import { describe, expect, it } from "vitest";
import { creditWindowLimitMicros, evaluateCreditWindow, nextUtcBillingDayReset } from "./index.js";

describe("allowance credit windows", () => {
  it("uses integer micro-USD limits from plan percentages and the full cycle allowance", () => {
    expect(creditWindowLimitMicros({ window: "5h", allowanceCredits: 1_500, percentage: 6 })).toBe(90 * 10_000);
    expect(creditWindowLimitMicros({ window: "day", allowanceCredits: 1_500, percentage: 12 })).toBe(180 * 10_000);
    expect(creditWindowLimitMicros({ window: "week", allowanceCredits: 1_500, percentage: 40 })).toBe(600 * 10_000);
    expect(creditWindowLimitMicros({ window: "cycle", allowanceCredits: 1_500 })).toBe(1_500 * 10_000);
    expect(creditWindowLimitMicros({ window: "day", allowanceCredits: 301, percentage: 12 })).toBe(36 * 10_000);
  });

  it("admits exactly the remaining allowance and refuses one additional micro-credit", () => {
    const limitMicros = creditWindowLimitMicros({ window: "day", allowanceCredits: 1_000, percentage: 12 });
    expect(evaluateCreditWindow({ window: "day", usedAllowanceMicros: limitMicros - 1, requestedAllowanceMicros: 1, limitMicros }).allowed).toBe(true);
    expect(evaluateCreditWindow({ window: "day", usedAllowanceMicros: limitMicros, requestedAllowanceMicros: 1, limitMicros }).allowed).toBe(false);
  });

  it("keeps top-up charges outside allowance-window usage", () => {
    const decision = evaluateCreditWindow({ window: "5h", usedAllowanceMicros: 50_000, requestedAllowanceMicros: 0,
      requestedTopUpMicros: 1_000_000, limitMicros: 50_000, resetsAt: "2026-12-08T05:00:00.000Z" });
    expect(decision).toMatchObject({ allowed: true, requestedAllowanceMicros: 0, requestedTopUpMicros: 1_000_000,
      resetsAt: "2026-12-08T05:00:00.000Z" });
  });

  it("resets the UTC billing day across year-end and leap-day boundaries", () => {
    expect(nextUtcBillingDayReset(new Date("2026-12-31T23:59:59.999Z"))).toBe("2027-01-01T00:00:00.000Z");
    expect(nextUtcBillingDayReset(new Date("2028-02-28T12:00:00.000Z"))).toBe("2028-02-29T00:00:00.000Z");
    expect(nextUtcBillingDayReset(new Date("2028-02-29T23:59:59.999Z"))).toBe("2028-03-01T00:00:00.000Z");
  });

  it("resets the default UTC billing day at midnight and validates numeric inputs", () => {
    expect(nextUtcBillingDayReset(new Date("2026-12-08T23:59:59.999Z"))).toBe("2026-12-09T00:00:00.000Z");
    expect(() => creditWindowLimitMicros({ window: "day", allowanceCredits: 0, percentage: 12 })).toThrow(RangeError);
    expect(() => evaluateCreditWindow({ window: "day", usedAllowanceMicros: -1, requestedAllowanceMicros: 0, limitMicros: 1 })).toThrow(RangeError);
  });
});
