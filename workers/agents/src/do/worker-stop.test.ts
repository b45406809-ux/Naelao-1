import { describe, expect, it } from "vitest";
import { NaelaoAgentDO } from "./NaelaoAgentDO.js";


describe("stopping one worker", () => {
  it("marks only a worker that is still going, and retires its branch", async () => {
    const running = new Set(["w1"]);
    const retired: string[] = [];
    const self = {
      ctx: { storage: { sql: { exec: (_sql: string, _now: number, id: string) => ({ toArray: () => running.delete(id) ? [{ changed: 1 }] : [] }) } } },
      retireWorkerBranchBestEffort: async (id: string) => { retired.push(id); },
    };
    const stop = (NaelaoAgentDO.prototype as unknown as { terminateSubAgentImpl(id: string): Promise<boolean> }).terminateSubAgentImpl;
    expect(await stop.call(self, "w1")).toBe(true);
    expect(await stop.call(self, "w1")).toBe(false);
    expect(retired).toEqual(["w1"]);
  });
});
