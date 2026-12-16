import { afterEach, describe, expect, it, vi } from "vitest";
import { evaluateCondition, type TriggerCondition } from "@naelao/events";

// D24.M7 events: property tests for evaluateCondition over a seeded random corpus (deterministic, no new dependency).

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ITERATIONS = 2_000;

describe("evaluateCondition properties (D24-05)", () => {
  afterEach(() => vi.useRealTimers());

  it("matches last_active_thread_idle exactly when the idle time reaches the threshold", () => {
    const rand = mulberry32(20261216);
    for (let i = 0; i < ITERATIONS; i += 1) {
      const idleMinutes = Math.floor(rand() * 1_000);
      const now = 1_800_000_000_000 + Math.floor(rand() * 1_000_000_000);
      const updatedAt = now - Math.floor((rand() * 3 - 0.5) * 2 * idleMinutes * 60_000 + rand() * 60_000);
      const condition: TriggerCondition = { type: "last_active_thread_idle", idle_minutes: idleMinutes };
      const result = evaluateCondition(condition, { lastActiveOtherThread: { id: "t-other", updated_at_ms: updatedAt }, now });
      const expected = now - updatedAt >= idleMinutes * 60_000;
      expect(result.matched).toBe(expected);
      expect(result.targetThreadId).toBe(expected ? "t-other" : undefined);
    }
  });

  it("is monotonic: once matched, a later clock still matches the same thread", () => {
    const rand = mulberry32(7);
    for (let i = 0; i < ITERATIONS; i += 1) {
      const idleMinutes = Math.floor(rand() * 100);
      const updatedAt = 1_800_000_000_000;
      const now = updatedAt + Math.floor(rand() * 200 * 60_000);
      const later = now + Math.floor(rand() * 60 * 60_000);
      const condition: TriggerCondition = { type: "last_active_thread_idle", idle_minutes: idleMinutes };
      const first = evaluateCondition(condition, { lastActiveOtherThread: { id: "t", updated_at_ms: updatedAt }, now });
      const second = evaluateCondition(condition, { lastActiveOtherThread: { id: "t", updated_at_ms: updatedAt }, now: later });
      if (first.matched) expect(second.matched).toBe(true);
    }
  });

  it("never matches last_active_thread_idle without another thread, even with a zero threshold", () => {
    expect(evaluateCondition({ type: "last_active_thread_idle", idle_minutes: 0 }, {})).toEqual({ matched: false });
  });

  it("always matches and never names a target thread", () => {
    expect(evaluateCondition({ type: "always" }, { now: 0 })).toEqual({ matched: true });
  });

  it("fails closed on a negative or non-finite idle threshold", () => {
    const other = { id: "t", updated_at_ms: 1_000_000 };
    for (const idle of [-5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(evaluateCondition({ type: "last_active_thread_idle", idle_minutes: idle }, { lastActiveOtherThread: other, now: 1_000_001 }).matched).toBe(false);
    }
  });

  it("does not mutate the context it is given", () => {
    const ctx = { lastActiveOtherThread: { id: "t", updated_at_ms: 1 }, now: 100 * 60_000 };
    const snapshot = JSON.stringify(ctx);
    evaluateCondition({ type: "last_active_thread_idle", idle_minutes: 1 }, ctx);
    expect(JSON.stringify(ctx)).toBe(snapshot);
  });

  it("uses the injected clock and falls back to Date.now when none is given", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(10 * 60_000);
    const cond: TriggerCondition = { type: "last_active_thread_idle", idle_minutes: 5 };
    expect(evaluateCondition(cond, { lastActiveOtherThread: { id: "t", updated_at_ms: 0 } }).matched).toBe(true);
    expect(evaluateCondition(cond, { lastActiveOtherThread: { id: "t", updated_at_ms: 0 }, now: 4 * 60_000 }).matched).toBe(false);
  });
});
