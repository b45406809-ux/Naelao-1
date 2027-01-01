import { describe, expect, it } from "vitest";
import router from "./index.js";

describe("D13 voice call socket", () => {
  const seen: Request[] = [];
  const env = { ENVIRONMENT: "staging", AGENTS_WORKER: { fetch: async (request: Request) => { seen.push(request); return new Response("forwarded"); } } };
  const open = (path: string, headers: Record<string, string>) =>
    router.fetch!(new Request(`https://router.example${path}`, { headers }) as never, env as never, { waitUntil() {}, passThroughOnException() {} } as never);

  it("reaches the Agents worker with its ticket and without caller-made identity headers", async () => {
    const response = await open("/agents/owner-voice-agent/voice-1?ticket=t", { upgrade: "websocket", "x-naelao-tenant-id": "someone" });
    expect(await response.text()).toBe("forwarded");
    expect(seen[0]!.url).toBe("https://router.example/agents/owner-voice-agent/voice-1?ticket=t");
    expect(seen[0]!.headers.get("x-naelao-tenant-id")).toBeNull();
  });

  it("forwards the live voice socket the same way", async () => {
    seen.length = 0;
    await open("/voice-realtime/voice-1?ticket=t", { upgrade: "websocket", "x-naelao-tenant-id": "someone" });
    expect(seen[0]!.url).toBe("https://router.example/voice-realtime/voice-1?ticket=t");
    expect(seen[0]!.headers.get("x-naelao-tenant-id")).toBeNull();
  });

  it("takes only a socket upgrade, and no other agent path", async () => {
    seen.length = 0;
    expect((await open("/agents/owner-voice-agent/voice-1", {})).status).toBe(426);
    await open("/agents/custom", { upgrade: "websocket" }).catch(() => undefined);
    expect(seen).toHaveLength(0);
  });
});
