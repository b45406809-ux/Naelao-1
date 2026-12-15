import { describe, expect, it, vi } from "vitest";
import { getQaSeedRunMode, normalizeCronScheduledTime, runQaSeedBatch } from "./qa-seed-smoke.js";

describe("private W0 smoke", () => {
  const tick = 1_797_038_700_000;
  it("requires the exact staging tick, a narrow admission window, and opt-in", () => {
    const raw = "smoke:" + tick;
    expect(getQaSeedRunMode("staging", "true", raw, tick, tick + 1_000)).toBe("smoke");
    expect(getQaSeedRunMode("production", "true", raw, tick, tick)).toBeNull();
    expect(getQaSeedRunMode("staging", "false", raw, tick, tick)).toBeNull();
    expect(getQaSeedRunMode("staging", "true", raw, tick, tick + 120_000)).toBeNull();
    expect(getQaSeedRunMode("staging", "true", raw, tick + 300_000, tick + 300_000)).toBeNull();
    expect(getQaSeedRunMode("staging", "true", raw, tick, tick - 1)).toBeNull();
  });
  it("admits foreground seed and cleanup modes only through the same staging tick gate", () => {
    expect(getQaSeedRunMode("staging", "true", "foreground:" + tick, tick + 3_000, tick + 4_000)).toBe("foreground");
    expect(getQaSeedRunMode("staging", "true", "foreground-cleanup:" + tick, tick + 3_000, tick + 4_000)).toBe("foreground-cleanup");
    expect(getQaSeedRunMode("production", "true", "foreground:" + tick, tick, tick)).toBeNull();
    expect(getQaSeedRunMode("staging", "false", "foreground-cleanup:" + tick, tick, tick)).toBeNull();
  });
  describe("cron clock drift and units", () => {
    const at = tick; // armed tick, 2026-12-12T02:45:00Z in ms
    it("accepts a cron that runs a few seconds after the armed tick (bounded drift)", () => {
      expect(getQaSeedRunMode("staging", "true", "prepare:" + at, at + 3_000, at + 4_100)).toBe("prepare");
      expect(getQaSeedRunMode("staging", "true", "smoke:" + at, at + 119_999, at + 119_999)).toBe("smoke");
    });
    it("accepts a cron clock reported in epoch seconds for the same armed tick", () => {
      // The telemetry showed 1797043503 (seconds): 02:45:03Z for a 02:45:00Z tick.
      const seconds = Math.floor((at + 3_000) / 1000);
      expect(getQaSeedRunMode("staging", "true", "prepare:" + at, seconds, at + 4_100)).toBe("prepare");
      expect(normalizeCronScheduledTime(seconds)).toBe(at + 3_000);
    });
    it("leaves epoch milliseconds unchanged", () => {
      expect(normalizeCronScheduledTime(at)).toBe(at);
    });
    it("rejects a cron that runs before its armed tick", () => {
      expect(getQaSeedRunMode("staging", "true", "smoke:" + at, at - 1, at)).toBeNull();
      expect(getQaSeedRunMode("staging", "true", "smoke:" + at, Math.floor((at - 1000) / 1000), at)).toBeNull();
    });
    it("rejects a cron that is a whole tick away from the armed tick (wrong tick)", () => {
      expect(getQaSeedRunMode("staging", "true", "smoke:" + at, at + 300_000, at + 300_000)).toBeNull();
      expect(getQaSeedRunMode("staging", "true", "smoke:" + (at + 300_000), at, at)).toBeNull();
    });
    it("rejects a request tick that is not a five-minute boundary", () => {
      expect(getQaSeedRunMode("staging", "true", "smoke:" + (at + 1000), at + 1000, at + 1000)).toBeNull();
      expect(getQaSeedRunMode("staging", "true", "smoke:" + at.toString().slice(0, -3) + "abc", at, at)).toBeNull();
      expect(getQaSeedRunMode("staging", "true", "smoke:1e12", at, at)).toBeNull();
    });
    it("rejects an expired request, measured from the armed tick", () => {
      expect(getQaSeedRunMode("staging", "true", "prepare:" + at, at + 3_000, at + 120_000)).toBeNull();
      expect(getQaSeedRunMode("staging", "true", "prepare:" + at, at + 3_000, at + 3_600_000)).toBeNull();
    });
    it("denies production and any non-staging environment, even with a valid tick", () => {
      expect(getQaSeedRunMode("production", "true", "prepare:" + at, at + 3_000, at + 4_100)).toBeNull();
      expect(getQaSeedRunMode("development", "true", "prepare:" + at, at + 3_000, at + 4_100)).toBeNull();
      expect(getQaSeedRunMode("staging", undefined, "prepare:" + at, at + 3_000, at + 4_100)).toBeNull();
    });
    it("rejects extra segments and unknown modes", () => {
      expect(getQaSeedRunMode("staging", "true", "prepare:" + at + ":x", at, at)).toBeNull();
      expect(getQaSeedRunMode("staging", "true", "seed:" + at, at, at)).toBeNull();
    });
  });

  const body = { space_id: "qa-space", seed_batch_id: "batch" };
  const leg = (call: (path: string, body: Record<string, unknown>) => Promise<Response>) =>
    ({ name: "billing" as const, call, seed: "/seed", unseed: "/unseed", rows: [{ row_id: "one" }] });

  it("requires exact insert and removal receipts plus an empty replay", async () => {
    const call = vi.fn()
      .mockResolvedValueOnce(Response.json({ seed_batch_id: "batch", inserted: 1 }))
      .mockResolvedValueOnce(Response.json({ seed_batch_id: "batch", deleted: 1 }))
      .mockResolvedValueOnce(Response.json({ seed_batch_id: "batch", deleted: 0 }));
    const proof = await runQaSeedBatch("qa-space", "batch", [leg(call)]);
    expect(proof.success).toBe(true);
    expect(call.mock.calls).toEqual([
      ["/seed", { ...body, rows: [{ row_id: "one" }] }], ["/unseed", body], ["/unseed", body],
    ]);
  });

  it("cleans an ambiguous seed and stops without seeding a second leg", async () => {
    const call = vi.fn().mockRejectedValueOnce(new Error("lost response"))
      .mockResolvedValueOnce(Response.json({ seed_batch_id: "batch", deleted: 1 }))
      .mockResolvedValueOnce(Response.json({ seed_batch_id: "batch", deleted: 0 }));
    const later = vi.fn();
    const proof = await runQaSeedBatch("qa-space", "batch", [leg(call), leg(later)]);
    expect(proof.success).toBe(false);
    expect(proof.receipts[0]).toMatchObject({ seeded: false, cleaned: true, empty: true });
    expect(later).not.toHaveBeenCalled();
  });

  it("fails closed if cleanup does not acknowledge the exact batch", async () => {
    const call = vi.fn()
      .mockResolvedValueOnce(Response.json({ seed_batch_id: "batch", inserted: 1 }))
      .mockResolvedValueOnce(Response.json({ seed_batch_id: "other", deleted: 1 }));
    const proof = await runQaSeedBatch("qa-space", "batch", [leg(call)]);
    expect(proof.success).toBe(false);
    expect(call).toHaveBeenCalledTimes(2);
  });
});
