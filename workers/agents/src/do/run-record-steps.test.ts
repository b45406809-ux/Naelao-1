// P30.01: a step is saved when it happens, so a run that stops halfway still has its record.
import { describe, expect, it } from "vitest";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { NaelaoAgentDO } from "./NaelaoAgentDO.js";

describe("run record saved step by step", () => {
  it("keeps every step before a stop, and a resumed run adds after them", () => {
    const storage = createDOStorage();
    const agent = new NaelaoAgentDO({ storage, id: { toString: () => "agent-do" }, waitUntil: () => undefined } as never,
      { PLATFORM_SECRET: "made-up" } as never) as unknown as {
        ensureInit(): void;
        nextTraceSeq(runId: string): number;
        writeTraceRows(runId: string, steps: unknown[], userId?: string): void;
      };
    agent.ensureInit();
    const step = (seq: number, name: string) => ({ seq, ts: seq + 1, phase: "run", name, ok: true });
    const rows = () => storage.sql.exec("SELECT seq, name FROM run_traces WHERE run_id = 'r1' ORDER BY seq").toArray();

    expect(agent.nextTraceSeq("r1")).toBe(0);
    agent.writeTraceRows("r1", [step(0, "mail.read")], "ann");
    agent.writeTraceRows("r1", [step(1, "mail.send")], "ann");
    expect(rows()).toEqual([{ seq: 0, name: "mail.read" }, { seq: 1, name: "mail.send" }]);

    const next = agent.nextTraceSeq("r1");
    expect(next).toBe(2);
    agent.writeTraceRows("r1", [step(next, "answer")], "ann");
    expect(rows()).toHaveLength(3);
  });
});
