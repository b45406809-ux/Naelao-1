import { describe, expect, it, vi } from "vitest";
import { signInternalRequest } from "@naelao/http";
import worker, { WsHubDO } from "./index";

vi.mock("cloudflare:workers", () => ({ DurableObject: class { ctx: unknown; env: unknown; constructor(ctx: unknown, env: unknown) { this.ctx = ctx; this.env = env; } } }));

const secret = "test-secret";

function hubNames() {
  const names: string[] = [];
  const env = { PLATFORM_SECRET: secret, ENVIRONMENT: "development", WS_HUB: {
    idFromName: (name: string) => { names.push(name); return name; },
    get: () => ({ fetch: async (request: Request) => new Response(await request.text()) }),
  } };
  return { names, env };
}

describe("one hub per Space (D20.M3.4)", () => {
  it("routes a broadcast and a socket for a Space to the same hub, body unchanged", async () => {
    const { names, env } = hubNames();
    const body = JSON.stringify({ spaceId: "s1", event: "e", data: {} });
    const sent = await worker.fetch(await signInternalRequest(new Request("https://ws/broadcast", { method: "POST", headers: { "x-naelao-tenant-id": "t1" }, body }), secret), env as never);
    expect(await sent.text()).toBe(body);
    await worker.fetch(new Request("https://ws/ws?tenantId=t1&spaceId=s1"), env as never);
    await worker.fetch(new Request("https://ws/ws?tenantId=t1&spaceId=s2"), env as never);
    expect(names).toEqual(["ws:t1:s1", "ws:t1:s1", "ws:t1:s2"]);
  });

  it("fans one broadcast out to 2,000 sockets well inside 200 ms (T1-1)", () => {
    let received = 0;
    const meta = { tenantId: "t1", spaceId: "s1", userId: "u1" };
    const sockets = Array.from({ length: 2000 }, () => ({ send: () => { received++; }, deserializeAttachment: () => meta, close() {} }));
    const ctx = { storage: { sql: { exec: () => [] } }, getTags: () => [], getWebSockets: () => sockets };
    const hub = new WsHubDO(ctx as never, { PLATFORM_SECRET: secret, ENVIRONMENT: "development", WS_HUB: {} as never });
    for (const socket of sockets) (hub as unknown as { restoreSession(ws: unknown): void }).restoreSession(socket);
    const times: number[] = [];
    for (let i = 0; i < 20; i++) {
      const start = performance.now();
      hub.webSocketMessage(sockets[0] as never, JSON.stringify({ type: "presence.update", cursor_line: i }));
      times.push(performance.now() - start);
    }
    expect(Math.max(...times)).toBeLessThan(200);
    // Twenty updates inside a second are one send now and one waiting, not twenty.
    expect(received).toBe(2000);
  });
});
