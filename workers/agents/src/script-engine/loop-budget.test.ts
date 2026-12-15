import { describe, expect, it } from "vitest";
import { assessBudget, type BudgetState, type LoopBudget } from "./loop-budget.js";

const budget: LoopBudget = { maxSteps: 50, maxTokens: 100_000, maxStallSteps: 6 };
const state = (over: Partial<BudgetState> = {}): BudgetState => ({
  step: 1, tokensUsed: 0, stallSteps: 0, now: 0, longestStepMs: 0, ...over,
});

describe("reasoner token budget margin", () => {
  it("marks the next call final when a 14k largest call cannot fit in 12k remaining", () => {
    expect(assessBudget(budget, state({ tokensUsed: 88_000, maxCallTokens: 14_000 })))
      .toEqual({ verdict: "final", reason: "almost out of token budget" });
  });

  it("uses the 6k floor until the observed-call margin is larger", () => {
    expect(assessBudget(budget, state({ tokensUsed: 94_000, maxCallTokens: 4_000 })).verdict).toBe("final");
    expect(assessBudget(budget, state({ tokensUsed: 83_199, maxCallTokens: 14_000 })).verdict).toBe("continue");
  });

  it("allows at most one call beyond the ceiling, bounded by the largest observed call", () => {
    let tokensUsed = 0;
    let maxCallTokens = 0;
    for (let step = 0; step < 100; step++) {
      const verdict = assessBudget({ ...budget, maxTokens: 50_000 }, state({ step, tokensUsed, maxCallTokens }));
      if (verdict.verdict === "exhausted") break;
      // Each synthetic call is no larger than the maximum call already observed, or one first call.
      const callTokens = 14_000;
      maxCallTokens = Math.max(maxCallTokens, callTokens);
      tokensUsed += callTokens;
      if (verdict.verdict === "final") break;
    }
    expect(tokensUsed).toBeLessThanOrEqual(50_000 + 14_000);
  });

  it("keeps the deadline margin based on the longest step", () => {
    expect(assessBudget({ ...budget, deadlineAt: 20_000 }, state({ now: 1_000, longestStepMs: 19_000 })))
      .toEqual({ verdict: "final", reason: "almost out of time" });
  });
});

// Spec D06.4: deadlineAt is computed on the DO clock and the provider takes 60 s per call. The loop
// must issue its final verdict before the deadline and never start a step at or past it.
describe("deadline with 60 s provider latency (spec D06.4)", () => {
  it("issues the final verdict before the deadline and starts no step past it", () => {
    const start = 1_000_000;
    const deadlineAt = start + 200_000;
    let now = start;
    let longestStepMs = 0;
    const starts: number[] = [];
    let finalAt: number | undefined;
    for (let step = 1; step < 50; step++) {
      const verdict = assessBudget({ ...budget, deadlineAt }, state({ step, now, longestStepMs }));
      if (verdict.verdict === "exhausted") break;
      starts.push(now);
      if (verdict.verdict === "final") { finalAt = now; break; }
      now += 60_000; // provider latency
      longestStepMs = Math.max(longestStepMs, 60_000);
    }
    expect(finalAt).toBeDefined();
    expect(finalAt!).toBeLessThan(deadlineAt);
    expect(starts.every((t) => t < deadlineAt)).toBe(true);
    // The final call is the last one; nothing would start after it even with the full latency.
    expect(assessBudget({ ...budget, deadlineAt }, state({ step: 9, now: deadlineAt, longestStepMs })).verdict).toBe("exhausted");
  });
});
