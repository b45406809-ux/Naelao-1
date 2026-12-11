import { describe, expect, it } from "vitest";
import { childBudgetMicroUsd, type ChildBudgetInput } from "./inherited-budget.js";

describe("inherited child budget", () => {
  it("child never exceeds parent remaining", () => {
    expect(childBudgetMicroUsd({ parentRemainingMicroUsd: 1000, parentHeldByOtherChildrenMicroUsd: 0 })).toBe(1000);
    expect(childBudgetMicroUsd({ parentRemainingMicroUsd: 1000, parentHeldByOtherChildrenMicroUsd: 0, childCapMicroUsd: 5000 })).toBe(1000);
  });

  it("two children sharing a parent cannot jointly exceed it", () => {
    const parentRemainingMicroUsd = 1000;
    const a = childBudgetMicroUsd({ parentRemainingMicroUsd, parentHeldByOtherChildrenMicroUsd: 0, childCapMicroUsd: 600 });
    const b = childBudgetMicroUsd({ parentRemainingMicroUsd, parentHeldByOtherChildrenMicroUsd: a });
    expect(a).toBe(600);
    expect(b).toBe(400);
    expect(a + b).toBeLessThanOrEqual(parentRemainingMicroUsd);
  });

  it("cap smaller than remaining wins", () => {
    expect(childBudgetMicroUsd({ parentRemainingMicroUsd: 1000, parentHeldByOtherChildrenMicroUsd: 0, childCapMicroUsd: 250 })).toBe(250);
  });

  it("returns 0 when held by others exceeds remaining", () => {
    expect(childBudgetMicroUsd({ parentRemainingMicroUsd: 1000, parentHeldByOtherChildrenMicroUsd: 1500 })).toBe(0);
  });

  it("returns 0 when parent remaining is zero", () => {
    expect(childBudgetMicroUsd({ parentRemainingMicroUsd: 0, parentHeldByOtherChildrenMicroUsd: 0, childCapMicroUsd: 500 })).toBe(0);
  });

  it("rejects NaN, Infinity, negative and non-integer values in every field", () => {
    const bad = [Number.NaN, Number.POSITIVE_INFINITY, -1, 1.5];
    const base: ChildBudgetInput = { parentRemainingMicroUsd: 1000, parentHeldByOtherChildrenMicroUsd: 0, childCapMicroUsd: 500 };
    for (const field of ["parentRemainingMicroUsd", "parentHeldByOtherChildrenMicroUsd", "childCapMicroUsd"] as const) {
      for (const value of bad) {
        expect(() => childBudgetMicroUsd({ ...base, [field]: value })).toThrow(/invalid_inherited_budget/);
        expect(() => childBudgetMicroUsd({ ...base, [field]: value })).toThrow(`invalid_inherited_budget:${field}`);
      }
    }
  });

  it("seeded property check: integer, bounded by parent remaining and cap", () => {
    // mulberry32: small deterministic PRNG, no dependency.
    let seed = 0x9e3779b9;
    const rand = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const int = (max: number) => Math.floor(rand() * (max + 1));
    for (let i = 0; i < 200; i++) {
      const parentRemainingMicroUsd = int(1_000_000);
      const parentHeldByOtherChildrenMicroUsd = int(1_200_000);
      const hasCap = rand() < 0.5;
      const input: ChildBudgetInput = { parentRemainingMicroUsd, parentHeldByOtherChildrenMicroUsd };
      if (hasCap) input.childCapMicroUsd = int(1_000_000);
      const result = childBudgetMicroUsd(input);
      expect(Number.isInteger(result)).toBe(true);
      expect(result).toBeGreaterThanOrEqual(0);
      expect(result).toBeLessThanOrEqual(parentRemainingMicroUsd);
      if (hasCap) expect(result).toBeLessThanOrEqual(input.childCapMicroUsd as number);
    }
  });
});
