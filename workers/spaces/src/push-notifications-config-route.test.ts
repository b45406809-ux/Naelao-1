import { describe, expect, it, vi } from "vitest";
import { mintInternalToken } from "@naelao/http";
import worker from "./index.js";

async function get(env: Record<string, unknown>) {
  const token = await mintInternalToken("platform-secret", "tenant-a");
  return worker.fetch!(new Request("https://spaces/spaces/space-a/push-notifications", {
    headers: { "x-naelao-tenant-id": "tenant-a", "x-naelao-user-id": "user-a", "x-naelao-role": "owner", "x-naelao-internal-token": token },
  }), { PLATFORM_SECRET: "platform-secret", ...env } as never, {} as ExecutionContext);
}

describe("GET /spaces/:spaceId/push-notifications", () => {
  it("answers 200 {enabled:false} when the notifications binding is absent", async () => {
    const response = await get({});
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ enabled: false, configured: false });
  });

  it("maps an upstream 503 (push not configured) to a 200 config probe", async () => {
    const fetch = vi.fn(async () => Response.json({ enabled: false }, { status: 503 }));
    const response = await get({ NOTIFICATIONS_WORKER: { fetch } });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ enabled: false, configured: false });
  });

  it("passes through a configured public key", async () => {
    const fetch = vi.fn(async () => Response.json({ enabled: true, publicKey: "pk" }));
    const response = await get({ NOTIFICATIONS_WORKER: { fetch } });
    expect(await response.json()).toEqual({ enabled: true, publicKey: "pk" });
  });
});
