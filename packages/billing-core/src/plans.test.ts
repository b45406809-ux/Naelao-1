import { describe, expect, it } from "vitest";
import { assertTaskEscrow, clampPlanParallelism, PERSONAL_DAILY_BUDGET_USD, planCreditAllowanceMicros, PLANS } from "./plans.js";
describe("plans", () => {
  it("defines allowances", () => expect([PLANS.STARTER.monthlyCredits, PLANS.PRO.monthlyCredits, PLANS.ENTERPRISE.monthlyCredits]).toEqual([1500, 6000, 15000]));
  it("gives each shared plan its AI-use allowance in micro-USD", () => {
    expect([planCreditAllowanceMicros("free"), planCreditAllowanceMicros("growth"), planCreditAllowanceMicros("business"), planCreditAllowanceMicros(undefined)])
      .toEqual([3_000_000, 15_000_000, 60_000_000, 3_000_000]);
  });
  it("clamps starter but unlocks pro", () => {
    expect(clampPlanParallelism("starter", 4)).toBe(1);
    expect(clampPlanParallelism("pro", 4)).toBe(4);
  });
  it("fails closed when a task cannot fund its upfront escrow", () => {
    expect(assertTaskEscrow(30, 30)).toBe(30);
    expect(() => assertTaskEscrow(30, 29)).toThrow("approval required");
    expect(PERSONAL_DAILY_BUDGET_USD).toEqual({ minimum: 3, maximum: 5 });
  });
});
