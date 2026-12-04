import { describe, expect, it, vi } from "vitest";
import { forgetGroupPoolReservation, groupPoolAdmissionDisposition, releaseTrackedGroupPoolReservation } from "./group-pool-admission.js";

describe("group pool admission", () => {
  it("uses caller billing when the host pool is disabled or its cap is exhausted", () => {
    expect(groupPoolAdmissionDisposition(false, 200)).toBe("caller");
    expect(groupPoolAdmissionDisposition(true, 402)).toBe("caller");
  });

  it("uses the host pool only after a successful host project reservation", () => {
    expect(groupPoolAdmissionDisposition(true, 200)).toBe("host_pool");
    expect(groupPoolAdmissionDisposition(true, 204)).toBe("host_pool");
  });

  it("fails closed when the host spend service is unavailable", () => {
    expect(groupPoolAdmissionDisposition(true, 503)).toBe("unavailable");
  });

  it("keeps a denied-plan host hold tracked when release fails, then clears it after a successful retry", async () => {
    const reservations = new Map([ ["run-a:pool:1", { projectId: "host-a" }] ]);
    const pending = ["run-a:pool:1"];
    const release = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);

    await expect(releaseTrackedGroupPoolReservation("run-a:pool:1", reservations, pending, release)).resolves.toBe(false);
    expect(reservations.has("run-a:pool:1")).toBe(true);
    expect(pending).toEqual(["run-a:pool:1"]);

    await expect(releaseTrackedGroupPoolReservation("run-a:pool:1", reservations, pending, release)).resolves.toBe(true);
    expect(reservations.has("run-a:pool:1")).toBe(false);
    expect(pending).toEqual([]);
    expect(release).toHaveBeenCalledTimes(2);
  });

  it("retains tracking when the release request throws", async () => {
    const reservations = new Map([ ["run-a:pool:1", { projectId: "host-a" }] ]);
    const pending = ["run-a:pool:1"];

    await expect(releaseTrackedGroupPoolReservation("run-a:pool:1", reservations, pending, async () => { throw new Error("offline"); })).resolves.toBe(false);
    expect(reservations.has("run-a:pool:1")).toBe(true);
    expect(pending).toEqual(["run-a:pool:1"]);
  });

  it("clears settled reservations even after their inference was dequeued", () => {
    const reservations = new Map([ ["run-a:pool:1", { projectId: "host-a" }] ]);
    forgetGroupPoolReservation("run-a:pool:1", reservations, []);
    expect(reservations.size).toBe(0);
  });
});
