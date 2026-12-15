import { describe, expect, it } from "vitest";
import {
  nextCliff, requestCostMicroUsd, singleTierSchedule, validatePriceSchedule, worstCaseRequestMicroUsd,
  type PriceSchedule,
} from "./context-price.js";

const base = (over: Partial<PriceSchedule> = {}): PriceSchedule => ({
  model: "test/model-a",
  tiers: [{ fromInputTokens: 0, inUsdPer1M: 0.15, outUsdPer1M: 0.5 }],
  source: "fixture",
  observedAt: "2026-01-01T00:00:00Z",
  ...over,
});

const twoTier = (): PriceSchedule => base({
  tiers: [
    { fromInputTokens: 0, inUsdPer1M: 1, outUsdPer1M: 2 },
    { fromInputTokens: 200_000, inUsdPer1M: 3, outUsdPer1M: 6 },
  ],
});

const throwsInvalid = (fn: () => unknown, why?: string) => {
  let message = "";
  try { fn(); } catch (e) { message = (e as Error).message; }
  expect(message.startsWith("invalid_price_schedule:")).toBe(true);
  if (why) expect(message).toContain(why);
};

// Deterministic PRNG (mulberry32): reproducible property cases without a new dependency.
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("context price schedule", () => {
  it("prices a one-tier request exactly", () => {
    // 10,000 * 0.15/1M = 1.5 micro-USD; 1,000 * 0.50/1M = 0.5 micro-USD; total 2.
    expect(requestCostMicroUsd(base(), { inputTokens: 10_000, cachedInputTokens: 0, outputTokens: 1_000 })).toBe(2_000);
  });

  it("chooses the tier by total input tokens and applies it to all input", () => {
    const s = twoTier();
    // 199,999 input tokens: tier 1 ($1 in) => 199,999 micro-USD for input.
    expect(requestCostMicroUsd(s, { inputTokens: 199_999, cachedInputTokens: 0, outputTokens: 0 })).toBe(199_999);
    // 200,000 input tokens: tier 2 ($3 in) for ALL input => 600,000 micro-USD.
    expect(requestCostMicroUsd(s, { inputTokens: 200_000, cachedInputTokens: 0, outputTokens: 0 })).toBe(600_000);
    // Output at tier 2: 1,000 * 6/1M = 6,000 micro-USD.
    expect(requestCostMicroUsd(s, { inputTokens: 200_000, cachedInputTokens: 0, outputTokens: 1_000 })).toBe(606_000);
  });

  it("bills cached tokens at cacheReadUsdPer1M when present", () => {
    const s = base({ tiers: [{ fromInputTokens: 0, inUsdPer1M: 1, outUsdPer1M: 0, cacheReadUsdPer1M: 0.1 }] });
    // 1,000,000 input, of which 800,000 cached: 200,000 * $1 + 800,000 * $0.1 = $0.28 => 280,000 micro-USD.
    expect(requestCostMicroUsd(s, { inputTokens: 1_000_000, cachedInputTokens: 800_000, outputTokens: 0 })).toBe(280_000);
  });

  it("bills cached tokens at the full input price when cacheReadUsdPer1M is absent", () => {
    const s = base({ tiers: [{ fromInputTokens: 0, inUsdPer1M: 1, outUsdPer1M: 0 }] });
    expect(requestCostMicroUsd(s, { inputTokens: 1_000_000, cachedInputTokens: 800_000, outputTokens: 0 })).toBe(1_000_000);
  });

  it("always rounds up to whole micro-USD", () => {
    // 1 token at $0.15/1M = 0.15 micro-USD => 1.
    expect(requestCostMicroUsd(base(), { inputTokens: 1, cachedInputTokens: 0, outputTokens: 0 })).toBe(1);
    expect(requestCostMicroUsd(base(), { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 })).toBe(0);
  });

  it("reports the next cliff, or null when none remains", () => {
    const s = twoTier();
    expect(nextCliff(s, 0)).toBe(200_000);
    expect(nextCliff(s, 199_999)).toBe(200_000);
    expect(nextCliff(s, 200_000)).toBeNull();
    expect(nextCliff(s, 500_000)).toBeNull();
    expect(nextCliff(base(), 0)).toBeNull();
  });

  it("rejects invalid schedules", () => {
    throwsInvalid(() => validatePriceSchedule(base({
      tiers: [
        { fromInputTokens: 0, inUsdPer1M: 1, outUsdPer1M: 1 },
        { fromInputTokens: 100, inUsdPer1M: 1, outUsdPer1M: 1 },
        { fromInputTokens: 50, inUsdPer1M: 1, outUsdPer1M: 1 },
      ],
    })), "unsorted");
    throwsInvalid(() => validatePriceSchedule(base({ tiers: [{ fromInputTokens: 5, inUsdPer1M: 1, outUsdPer1M: 1 }] })), "first");
    throwsInvalid(() => validatePriceSchedule(base({ tiers: [{ fromInputTokens: 0, inUsdPer1M: -1, outUsdPer1M: 1 }] })), "negative");
    throwsInvalid(() => validatePriceSchedule(base({ tiers: [{ fromInputTokens: 0, inUsdPer1M: NaN, outUsdPer1M: 1 }] })), "finite");
    throwsInvalid(() => validatePriceSchedule(base({
      tiers: [0, 1, 2, 3, 4].map((i) => ({ fromInputTokens: i * 10, inUsdPer1M: 1, outUsdPer1M: 1 })),
    })), "tiers");
    throwsInvalid(() => validatePriceSchedule(base({ tiers: [] })), "tiers");
  });

  it("rejects cached tokens exceeding input tokens and negative token counts", () => {
    throwsInvalid(() => requestCostMicroUsd(base(), { inputTokens: 10, cachedInputTokens: 11, outputTokens: 0 }), "cached_exceeds_input");
    throwsInvalid(() => requestCostMicroUsd(base(), { inputTokens: -1, cachedInputTokens: 0, outputTokens: 0 }));
    throwsInvalid(() => requestCostMicroUsd(base(), { inputTokens: 1, cachedInputTokens: 0, outputTokens: Number.NaN }));
  });

  it("worst case equals a request with no cache hits and the maximum output", () => {
    const s = twoTier();
    expect(worstCaseRequestMicroUsd(s, 150_000, 4_096)).toBe(
      requestCostMicroUsd(s, { inputTokens: 150_000, cachedInputTokens: 0, outputTokens: 4_096 }),
    );
  });

  it("builds a single-tier schedule from per-token prices", () => {
    const s = singleTierSchedule("test/model-a", 0.15e-6, 0.5e-6, "snapshot", "2026-01-01T00:00:00Z");
    expect(s.tiers).toHaveLength(1);
    expect(s.tiers[0]?.fromInputTokens).toBe(0);
    expect(s.tiers[0]?.inUsdPer1M).toBeCloseTo(0.15, 10);
    expect(s.tiers[0]?.outUsdPer1M).toBeCloseTo(0.5, 10);
    expect(s.source).toBe("snapshot");
    expect(() => singleTierSchedule("test/model-a", -1, 0, "fixture", "2026-01-01T00:00:00Z")).toThrow(/^invalid_price_schedule:/);
  });

  it("cost is non-decreasing in input and output tokens within a tier (seeded property check)", () => {
    const rand = prng(20260101);
    const int = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));
    for (let i = 0; i < 100; i++) {
      const tierCount = int(1, 4);
      const starts = new Set<number>([0]);
      while (starts.size < tierCount) starts.add(int(1, 500_000));
      const sorted = [...starts].sort((a, b) => a - b);
      const s = base({
        tiers: sorted.map((from) => ({
          fromInputTokens: from,
          inUsdPer1M: rand() * 5,
          outUsdPer1M: rand() * 20,
          ...(rand() < 0.5 ? { cacheReadUsdPer1M: rand() * 5 } : {}),
        })),
      });
      // Pick a tier and a window inside it, so the comparison never crosses a price change.
      const k = int(0, tierCount - 1);
      const lo = sorted[k] ?? 0;
      const hi = (sorted[k + 1] ?? lo + 1_000_000) - 1;
      const n1 = int(lo, hi);
      const n2 = int(n1, hi);
      const o1 = int(0, 10_000);
      const o2 = int(o1, 10_000);

      const inCost1 = requestCostMicroUsd(s, { inputTokens: n1, cachedInputTokens: 0, outputTokens: o1 });
      const inCost2 = requestCostMicroUsd(s, { inputTokens: n2, cachedInputTokens: 0, outputTokens: o1 });
      expect(inCost2).toBeGreaterThanOrEqual(inCost1);

      const outCost1 = requestCostMicroUsd(s, { inputTokens: n1, cachedInputTokens: 0, outputTokens: o1 });
      const outCost2 = requestCostMicroUsd(s, { inputTokens: n1, cachedInputTokens: 0, outputTokens: o2 });
      expect(outCost2).toBeGreaterThanOrEqual(outCost1);
    }
  });
});
