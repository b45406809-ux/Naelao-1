// @vitest-environment jsdom
import * as React from "react";
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useLoad } from "./kit";
import { LiveTick, useLiveTick } from "./live";

const flush = () => act(async () => { await Promise.resolve(); });

describe("a canvas tab reading again", () => {
  function setup(load: () => Promise<string[]>) {
    let tick = 0;
    const hook = renderHook(() => useLoad(load, []), { wrapper: ({ children }) => <LiveTick.Provider value={tick}>{children}</LiveTick.Provider> });
    return { hook, next: async () => { tick++; hook.rerender(); await flush(); } };
  }

  it("shows what a bot changed without a spinner, and keeps the old object when nothing changed", async () => {
    const load = vi.fn().mockResolvedValueOnce(["open"]).mockResolvedValueOnce(["open"]).mockResolvedValue(["done"]);
    const { hook, next } = setup(load);
    await flush();
    const first = hook.result.current.data;
    await next();
    expect(hook.result.current.data).toBe(first);
    await next();
    expect(hook.result.current.data).toEqual(["done"]);
    expect(hook.result.current.loading).toBe(false);
  });

  it("leaves what is shown when the read fails or the person changed it meanwhile", async () => {
    let answer!: (value: string[]) => void;
    const load = vi.fn().mockResolvedValueOnce(["open"]).mockRejectedValueOnce(new Error("offline")).mockImplementation(() => new Promise<string[]>((done) => { answer = done; }));
    const { hook, next } = setup(load);
    await flush();
    await next();
    expect(hook.result.current).toMatchObject({ data: ["open"], error: null });
    await next();
    act(() => hook.result.current.setData(["ticked here"]));
    await act(async () => { answer(["open"]); });
    expect(hook.result.current.data).toEqual(["ticked here"]);
  });

  it("counts during a reply, when it ends, and slowly after", async () => {
    vi.useFakeTimers();
    const onReplyEnd = vi.fn();
    const hook = renderHook((replying: boolean) => useLiveTick({ replying, shown: true, onReplyEnd }), { initialProps: true });
    await act(async () => { vi.advanceTimersByTime(5_000); });
    expect(hook.result.current).toBe(1);
    hook.rerender(false);
    expect(hook.result.current).toBe(2);
    expect(onReplyEnd).toHaveBeenCalledOnce();
    await act(async () => { vi.advanceTimersByTime(3_000); });
    expect(hook.result.current).toBe(3);
    await act(async () => { vi.advanceTimersByTime(27_000); });
    expect(hook.result.current).toBe(4);
    vi.useRealTimers();
  });

  it("never has two reads of one tab on a slow connection, and stops while the page is hidden", async () => {
    let answer!: (value: string[]) => void;
    const load = vi.fn().mockResolvedValueOnce(["open"]).mockImplementation(() => new Promise<string[]>((done) => { answer = done; }));
    const { next } = setup(load);
    await flush();
    await next();
    await next();
    await next();
    expect(load).toHaveBeenCalledTimes(2);
    await act(async () => { answer(["open"]); });

    vi.useFakeTimers();
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    const hook = renderHook(() => useLiveTick({ replying: true, shown: true, onReplyEnd: () => {} }));
    await act(async () => { vi.advanceTimersByTime(60_000); });
    expect(hook.result.current).toBe(0);
    visibility.mockReturnValue("visible");
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(hook.result.current).toBe(1);
    visibility.mockRestore();
    vi.useRealTimers();
  });
});
