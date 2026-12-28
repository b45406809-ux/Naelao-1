// D16.M7: only a signed internal call reaches the machine's revoke.
import { describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { mintInternalToken, signInternalRequest } from "@naelao/http";
import { revokeTunnelRoute } from "./revoke-route.js";
import type { AgentsEnv } from "../index.js";

describe("internal tunnel revoke", () => {
  it("refuses an unsigned call and closes the named machine on a signed one", async () => {
    const stubFetch = vi.fn(async (_r: Request) => Response.json({ ok: true }));
    const env = { PLATFORM_SECRET: "secret", LOCAL_TUNNEL: { idFromName: (n: string) => n, get: () => ({ fetch: stubFetch }) } } as unknown as AgentsEnv;
    const app = new Hono<{ Bindings: AgentsEnv }>(); app.post("/internal/tunnels/revoke", revokeTunnelRoute);
    const request = () => new Request("http://agents/internal/tunnels/revoke", { method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant-a" }, body: JSON.stringify({ spaceId: "space-a", machineId: "machine-a" }) });
    expect((await app.fetch(request(), env)).status).toBe(403);
    expect(stubFetch).not.toHaveBeenCalled();
    const signed = request();
    signed.headers.set("x-naelao-internal-token", await mintInternalToken("secret", "tenant-a"));
    const response = await app.fetch(await signInternalRequest(signed, "secret"), env);
    expect(response.status).toBe(200);
    expect(new URL(stubFetch.mock.calls[0]![0].url).pathname).toBe("/revoke");
  });
});
