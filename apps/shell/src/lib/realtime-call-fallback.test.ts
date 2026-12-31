import { afterEach, describe, expect, it, vi } from "vitest";
import { RealtimeCallClient } from "./realtime-call";

class Socket {
  static OPEN = 1;
  static all: Socket[] = [];
  readyState = 1;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  constructor() { Socket.all.push(this); }
  send() {}
  close() {}
  say(event: unknown) { this.onmessage?.({ data: JSON.stringify(event) }); }
}

afterEach(() => { vi.unstubAllGlobals(); Socket.all = []; });

const start = async () => {
  vi.stubGlobal("WebSocket", Socket);
  vi.stubGlobal("window", { setInterval: () => 0, clearInterval: () => {}, setTimeout: () => 0 });
  const calls = { unavailable: 0, error: 0 };
  const client = new RealtimeCallClient({
    url: async () => "wss://test", onStatus: () => {}, onLine: () => {},
    onError: () => { calls.error += 1; }, onUnavailable: () => { calls.unavailable += 1; },
  });
  // The connection alone: audio needs a browser.
  await (client as unknown as { connect(again: boolean): Promise<void> }).connect(false);
  return calls;
};
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("falling back from live voice", () => {
  it("tries a second time, then gives up on live voice", async () => {
    const calls = await start();
    Socket.all[0]!.say({ type: "ended", reason: "voice_provider_refused_403" });
    await tick();
    expect(Socket.all).toHaveLength(2);
    expect(calls.unavailable).toBe(0);
    Socket.all[1]!.say({ type: "ended", reason: "voice_provider_refused_403" });
    expect(calls).toEqual({ unavailable: 1, error: 0 });
  });
  it("falls back when a running call loses the provider for good", async () => {
    const calls = await start();
    Socket.all[0]!.say({ type: "ready" });
    Socket.all[0]!.say({ type: "ended", reason: "provider_lost" });
    expect(calls).toEqual({ unavailable: 1, error: 0 });
  });
  it("does not fall back for something a basic call would hit too", async () => {
    const calls = await start();
    Socket.all[0]!.say({ type: "ended", reason: "credits" });
    expect(calls).toEqual({ unavailable: 0, error: 1 });
  });
});
