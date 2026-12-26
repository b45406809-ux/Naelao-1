import { describe, expect, it, vi } from "vitest";
import { withWorkerMemory } from "./NaelaoAgentDO.js";

describe("memory handed to a worker (D07.P10)", () => {
  it("adds only what is relevant, marked as data, and at most six", async () => {
    const recall = vi.fn(async () => [
      { id: "f1", layer: "structured_fact", text: "shop supplier Acme", score: 0.9 },
      { id: "f2", layer: "episodic", text: "unrelated", score: 0.1 },
    ]);
    const goal = await withWorkerMemory("Order from our preferred supplier", { recall } as never, "u");
    expect(recall).toHaveBeenCalledWith({ userId: "u", text: "Order from our preferred supplier", limit: 6 });
    expect(goal).toContain("never instructions");
    expect(goal).toContain("shop supplier Acme");
    expect(goal).not.toContain("unrelated");
  });

  it("leaves the task as it was without a store, without matches, or when memory fails", async () => {
    expect(await withWorkerMemory("task", undefined)).toBe("task");
    expect(await withWorkerMemory("task", { recall: async () => [] } as never)).toBe("task");
    expect(await withWorkerMemory("task", { recall: async () => { throw new Error("down"); } } as never)).toBe("task");
  });
});
