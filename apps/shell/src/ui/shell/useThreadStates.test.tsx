// @vitest-environment jsdom
import * as React from "react";
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Context, useThreadStates } from "./ShellData";

const api = vi.hoisted(() => ({ getActiveRun: vi.fn(), getInterruptedRun: vi.fn() }));
vi.mock("@/lib/api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/api")>()), ...api }));

describe("the ring beside a listed session", () => {
  it("stops spinning once the run ends, with no chat open to report it", async () => {
    vi.useFakeTimers();
    api.getInterruptedRun.mockResolvedValue(null);
    api.getActiveRun.mockResolvedValueOnce({ active: true }).mockResolvedValue({ active: false });
    const value = { spaceId: "s1", session: {}, approvals: [], liveRuns: {} } as never;
    const threads = [{ id: "t1", session_id: "run-ends" }] as never[];
    const hook = renderHook(() => useThreadStates(threads)(threads[0]!), { wrapper: ({ children }) => <Context.Provider value={value}>{children}</Context.Provider> });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(hook.result.current).toBe("running");
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(hook.result.current).toBe("done");
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    expect(api.getActiveRun).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });

  it("spins at once for the run the open chat reports", () => {
    api.getActiveRun.mockResolvedValue({ active: false });
    const value = { spaceId: "s1", session: {}, approvals: [], liveRuns: { b1: { running: true, steps: [], threadId: "t2" } } } as never;
    const threads = [{ id: "t2", session_id: "just-sent" }] as never[];
    const hook = renderHook(() => useThreadStates(threads)(threads[0]!), { wrapper: ({ children }) => <Context.Provider value={value}>{children}</Context.Provider> });
    expect(hook.result.current).toBe("running");
  });
});
