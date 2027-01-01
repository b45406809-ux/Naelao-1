// @vitest-environment jsdom
import * as React from "react";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Context } from "../../shell/ShellData";
import { useStarterInstall } from "./starter-install";

const api = vi.hoisted(() => ({ activateSpaceTemplate: vi.fn() }));
vi.mock("@/lib/api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/api")>()), ...api }));
const say = vi.hoisted(() => vi.fn());
vi.mock("../../kit", async (importOriginal) => ({ ...(await importOriginal<typeof import("../../kit")>()), useFeedback: () => ({ say }) }));

const reloadSpaces = vi.fn();
const mount = (space: Record<string, unknown>) => {
  const value = { spaceId: space.id, space, session: { endUserId: "u1" }, reloadSpaces } as never;
  return renderHook(() => useStarterInstall(), { wrapper: ({ children }) => <Context.Provider value={value}>{children}</Context.Provider> });
};
const fresh = (id: string, extra: Record<string, unknown> = {}) => ({ id, space_status: "active", role: "owner", pending_blueprint_id: "tpl_receptionist_v1", ...extra });
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(60_000); });

describe("the starter bot picked at sign-up", () => {
  beforeEach(() => { vi.useFakeTimers(); vi.clearAllMocks(); api.activateSpaceTemplate.mockResolvedValue({}); });
  afterEach(() => { vi.useRealTimers(); });

  it("is installed once the Space is ready, without a click", async () => {
    mount(fresh("s1")); mount(fresh("s1"));
    await settle();
    expect(api.activateSpaceTemplate).toHaveBeenCalledTimes(1);
    expect(api.activateSpaceTemplate).toHaveBeenCalledWith("s1", "tpl_receptionist_v1", { endUserId: "u1" });
    expect(reloadSpaces).toHaveBeenCalled();
  });

  it("is tried again after a passing failure", async () => {
    api.activateSpaceTemplate.mockRejectedValueOnce(new Error("get: Reduce your rate of simultaneous reads on the same object. (10058)"));
    mount(fresh("s2"));
    await settle();
    expect(api.activateSpaceTemplate).toHaveBeenCalledTimes(2);
    expect(say).not.toHaveBeenCalled();
    expect(reloadSpaces).toHaveBeenCalled();
  });

  it("says so when it keeps failing", async () => {
    api.activateSpaceTemplate.mockRejectedValue(new Error("no"));
    mount(fresh("s3"));
    await settle();
    expect(api.activateSpaceTemplate).toHaveBeenCalledTimes(3);
    expect(say).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["s4", { space_status: "provisioning" }],
    ["s5", { role: "member" }],
    ["s6", { pending_blueprint_id: "bp_from_the_marketplace" }],
    ["s7", { pending_blueprint_id: null }],
  ])("is left alone: %s", async (id, extra) => {
    mount(fresh(id, extra));
    await settle();
    expect(api.activateSpaceTemplate).not.toHaveBeenCalled();
  });
});
