import { describe, expect, it, vi } from "vitest";
import { broadcastSpaceEvent } from "./realtime.js";
import { verifyInternalTokenV2 } from "./internal-token-v2.js";

describe("best-effort realtime broadcasts", () => {
  it("sends scoped event data to the gateway and ignores HTTP failures", async () => {
    const fetch = vi.fn(
      async (_input: Request | string, _init?: RequestInit) =>
        new Response("unavailable", { status: 503 })
    );
    await expect(
      broadcastSpaceEvent(
        { WS_GATEWAY: { fetch }, PLATFORM_SECRET: "platform-secret" },
        "tenant-1",
        "space-1",
        "project.updated",
        { projectId: "project-1" }
      )
    ).resolves.toBeUndefined();
    const [request] = fetch.mock.calls[0] ?? [];
    expect(request).toBeInstanceOf(Request);
    expect((request as Request).headers.get("x-naelao-tenant-id")).toBe(
      "tenant-1"
    );
    // D20.8.1: the raw platform secret is never sent; the body is bound by a v2 token.
    expect((request as Request).headers.get("x-naelao-platform-secret")).toBeNull();
    const token = (request as Request).headers.get("x-naelao-internal-token") ?? undefined;
    const bodyText = await (request as Request).clone().text();
    expect(
      await verifyInternalTokenV2(
        token,
        { tenantId: "tenant-1", userId: "", role: "", method: "POST", path: "/broadcast", body: bodyText },
        "platform-secret"
      )
    ).toBe(true);
    expect(
      await verifyInternalTokenV2(
        token,
        { tenantId: "tenant-1", userId: "", role: "", method: "POST", path: "/broadcast", body: bodyText + " " },
        "platform-secret"
      )
    ).toBe(false);
    await expect((request as Request).json()).resolves.toEqual({
      spaceId: "space-1",
      event: "project.updated",
      data: { projectId: "project-1" },
    });
  });

  it("no-ops without a binding or scope and swallows network errors", async () => {
    const fetch = vi.fn(
      async (_input: Request | string, _init?: RequestInit) => {
        throw new Error("network failure");
      }
    );
    await broadcastSpaceEvent(
      { PLATFORM_SECRET: "secret" },
      "tenant-1",
      "space-1",
      "x",
      {}
    );
    await broadcastSpaceEvent(
      { WS_GATEWAY: { fetch }, PLATFORM_SECRET: "secret" },
      "",
      "space-1",
      "x",
      {}
    );
    expect(fetch).not.toHaveBeenCalled();
    await expect(
      broadcastSpaceEvent(
        { WS_GATEWAY: { fetch }, PLATFORM_SECRET: "secret" },
        "tenant-1",
        "space-1",
        "x",
        {}
      )
    ).resolves.toBeUndefined();
  });
});
