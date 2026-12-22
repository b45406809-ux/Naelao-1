import { afterEach, describe, expect, it, vi } from "vitest";
import { NaelaoAgentDO } from "../../workers/agents/src/do/NaelaoAgentDO.js";
import { createDOStorage } from "./helpers/sqlite-do-shim.js";

function makeDO(env: Record<string, unknown> = {}) {
  const ctx = { storage: createDOStorage(), waitUntil() {}, blockConcurrencyWhile: async (f: () => unknown) => f() };
  const d = new NaelaoAgentDO(ctx as never, { PLATFORM_SECRET: "t", ...env } as never) as any;
  d.ensureInit();
  return { d, sql: ctx.storage.sql };
}

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe("NaelaoAgentDO run liveness", () => {
  it("heartbeat keeps a quiet live run fresh and stops at finish", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const { d, sql } = makeDO();
    d.openDurableRun("r1", "s1");
    vi.advanceTimersByTime(4 * 60_000);
    vi.setSystemTime(1_000_000 + 8 * 60_000);
    vi.advanceTimersByTime(60_000);
    expect(d.findActiveRunForSession("s1")?.run_id).toBe("r1");
    d.finishLiveRun("r1", { status: "completed", final_answer: "x" });
    const before = (sql.exec("SELECT updated_at FROM run_state WHERE run_id='r1'").toArray()[0] as any).updated_at;
    vi.advanceTimersByTime(5 * 60_000);
    const after = (sql.exec("SELECT updated_at FROM run_state WHERE run_id='r1'").toArray()[0] as any).updated_at;
    expect(after).toBe(before);
    expect(d.runHeartbeats.size).toBe(0);
  });

  it("GET /runs/:id returns 404 run_stale for a stale nonterminal durable row", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const { d } = makeDO();
    d.openDurableRun("r2", "s1");
    d.stopRunHeartbeat("r2"); // simulate DO eviction: no heartbeat, nothing in memory
    expect(d.handleGetRun("r2").status).toBe(200);
    vi.setSystemTime(1_000_000 + 6 * 60_000);
    const res = d.handleGetRun("r2");
    expect(res.status).toBe(404);
    expect(((await res.json()) as any).error_code).toBe("run_stale");
  });

  it("writeAgentAnswerToSession reports non-2xx and thrown failures", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response("no", { status: 500 }))
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce(new Response("{}", { status: 201 }));
    const { d } = makeDO({ SPACES_WORKER: { fetch }, PLATFORM_SECRET: "s" });
    d.internalHeaders = async () => ({ "x-naelao-tenant-id": "t" });
    expect(await d.writeAgentAnswerToSession("s", "sp", "t", "a", "ag", undefined, "run9")).toBe(false);
    expect(await d.writeAgentAnswerToSession("s", "sp", "t", "a", "ag", undefined, "run9")).toBe(false);
    expect(await d.writeAgentAnswerToSession("s", "sp", "t", "a", "ag", undefined, "run9")).toBe(true);
    expect(err).toHaveBeenCalledTimes(2);
    expect(String(err.mock.calls[0][0])).toContain("run9");
  });
});
