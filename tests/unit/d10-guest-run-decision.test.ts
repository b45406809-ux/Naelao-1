import { describe, it, expect } from "vitest";
import { decideGuestRun } from "../../packages/billing-core/src/guest-run-decision.js";

// D10.M5.2 / T0-32: three branches. Model ids are passed in as data, never hard-coded here.
const GUEST = "guest-model-under-test";
const FALLBACK = "fallback-model-under-test";

describe("D10.M5.2 guest run decision (T0-32)", () => {
  it("branch 1: caller covers the guest estimate, run on the guest model", () => {
    expect(decideGuestRun({ guestModel: GUEST, estimateCredits: 40, callerBalanceCredits: 40 }))
      .toEqual({ action: "run", model: GUEST });
  });

  it("branch 2: shortfall with an affordable fallback runs on the fallback and says so", () => {
    const d = decideGuestRun({
      guestModel: GUEST, guestFallbackModel: FALLBACK,
      estimateCredits: 40, fallbackEstimateCredits: 10, callerBalanceCredits: 20,
    });
    expect(d.action).toBe("run_fallback");
    expect(d).toMatchObject({ model: FALLBACK });
    expect((d as { notice: string }).notice).toMatch(/fallback/i);
    expect((d as { notice: string }).notice.split("\n")).toHaveLength(1);
  });

  it("branch 3: shortfall without a fallback replies with price and balance, no model call", () => {
    expect(decideGuestRun({ guestModel: GUEST, estimateCredits: 40, callerBalanceCredits: 15 }))
      .toEqual({
        action: "reply",
        message: "Running this costs about 40 credits; your balance is 15. Top up or ask the host to sponsor.",
      });
  });

  it("an unaffordable fallback does not run; the reply is returned instead", () => {
    const d = decideGuestRun({
      guestModel: GUEST, guestFallbackModel: FALLBACK,
      estimateCredits: 40, fallbackEstimateCredits: 30, callerBalanceCredits: 20,
    });
    expect(d.action).toBe("reply");
  });

  it("headroom below the estimate counts as a shortfall even when balance covers it", () => {
    const d = decideGuestRun({ guestModel: GUEST, estimateCredits: 40, callerBalanceCredits: 500, callerHeadroomCredits: 12 });
    expect(d).toEqual({
      action: "reply",
      message: "Running this costs about 40 credits; your balance is 12. Top up or ask the host to sponsor.",
    });
  });

  it("adversarial: a fallback equal to the guest model is ignored", () => {
    const d = decideGuestRun({
      guestModel: GUEST, guestFallbackModel: GUEST,
      estimateCredits: 40, fallbackEstimateCredits: 1, callerBalanceCredits: 5,
    });
    expect(d.action).toBe("reply");
  });

  it("adversarial: a missing fallback estimate never authorizes a fallback run", () => {
    const d = decideGuestRun({ guestModel: GUEST, guestFallbackModel: FALLBACK, estimateCredits: 40, callerBalanceCredits: 5 });
    expect(d.action).toBe("reply");
  });

  it.each([
    ["negative balance", { callerBalanceCredits: -1 }],
    ["fractional estimate", { estimateCredits: 1.5 }],
    ["NaN headroom", { callerHeadroomCredits: Number.NaN }],
    ["unsafe integer", { estimateCredits: Number.MAX_SAFE_INTEGER + 2 }],
  ])("rejects invalid input: %s", (_name, override) => {
    const base = { guestModel: GUEST, estimateCredits: 40, callerBalanceCredits: 40 };
    expect(() => decideGuestRun({ ...base, ...override })).toThrow("guest_run_invalid_input");
  });

  it("rejects a missing guest model", () => {
    expect(() => decideGuestRun({ guestModel: "", estimateCredits: 1, callerBalanceCredits: 1 })).toThrow("guest_run_model_required");
  });
});
