import { describe, expect, it } from "vitest";
import { getPlanLimits, isFeatureAllowed, isPlanTierAtLeast, isPlanTier, type PlanLimits } from "@naelao/entitlements";

// D24.M7 entitlements: the plan matrix. Limits never shrink as the plan rises, boolean features are
// monotone, the worker budget follows its documented 10% rule, and unknown tiers fall back to free.

const TIERS = ["free", "growth", "business", "enterprise"] as const;
type Tier = (typeof TIERS)[number];
const NUMERIC = (Object.keys(getPlanLimits("free")) as Array<keyof PlanLimits>)
  .filter((key) => typeof getPlanLimits("free")[key] === "number");
const BOOLEAN = (Object.keys(getPlanLimits("free")) as Array<keyof PlanLimits>)
  .filter((key) => typeof getPlanLimits("free")[key] === "boolean");

describe("entitlements plan matrix (D24-05)", () => {
  it("never lowers a numeric limit as the plan rises", () => {
    for (const key of NUMERIC) {
      const values = TIERS.map((tier) => getPlanLimits(tier)[key] as number);
      for (let i = 1; i < values.length; i += 1) {
        expect(values[i], `${key} ${TIERS[i]}`).toBeGreaterThanOrEqual(values[i - 1] as number);
      }
    }
  });

  it("keeps each boolean feature monotone: a higher plan keeps every feature a lower plan has", () => {
    for (const key of BOOLEAN) {
      let seen = false;
      for (const tier of TIERS) {
        const allowed = getPlanLimits(tier)[key] as boolean;
        if (seen) expect(allowed, `${key} ${tier}`).toBe(true);
        seen = seen || allowed;
      }
    }
  });

  it("agrees between isFeatureAllowed and the limits table for every tier and feature", () => {
    for (const tier of TIERS) {
      for (const key of [...BOOLEAN, ...NUMERIC]) {
        const raw = getPlanLimits(tier)[key];
        const expected = typeof raw === "boolean" ? raw : (raw as number) > 0;
        expect(isFeatureAllowed(tier, key), `${tier} ${key}`).toBe(expected);
      }
    }
  });

  it("pins the worker token budget table; the documented 10% rule holds only for free", () => {
    // Open decision (owner): the PlanLimits comment says 10% of the daily quota, but growth, business and
    // enterprise carry 200k, 200k and 2M. Until the owner picks, the table is pinned so a change is deliberate.
    expect(Math.floor(getPlanLimits("free").daily_tokens! / 10)).toBe(getPlanLimits("free").max_worker_tokens);
    expect(TIERS.map((tier) => getPlanLimits(tier).max_worker_tokens)).toEqual([100_000, 200_000, 200_000, 2_000_000]);
  });

  it("returns frozen limits that a caller cannot change for later checks", () => {
    const limits = getPlanLimits("business");
    expect(Object.isFrozen(limits)).toBe(true);
    expect(() => { (limits as { spaces: number }).spaces = 1; }).toThrow();
    expect(getPlanLimits("business").spaces).toBeGreaterThan(1);
  });

  it("falls back to free limits for unknown or corrupt tiers", () => {
    expect(isPlanTier("gold")).toBe(false);
    expect(getPlanLimits("gold" as Tier)).toEqual(getPlanLimits("free"));
    expect(getPlanLimits("__proto__" as Tier)).toEqual(getPlanLimits("free"));
  });

  it("orders plan floors and maps the legacy pro name to growth", () => {
    expect(isPlanTierAtLeast("business", "growth")).toBe(true);
    expect(isPlanTierAtLeast("growth", "business")).toBe(false);
    expect(isPlanTierAtLeast("growth", "pro")).toBe(true);
    expect(isPlanTierAtLeast("free", "pro")).toBe(false);
    expect(isPlanTierAtLeast("enterprise", "unknown-plan")).toBe(false);
    expect(isPlanTierAtLeast("corrupt", "free")).toBe(true);
  });
});
