import { describe, expect, it, vi } from "vitest";
import { getQaSeedRunMode, runQaSeedBatch } from "./qa-seed-smoke.js";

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
