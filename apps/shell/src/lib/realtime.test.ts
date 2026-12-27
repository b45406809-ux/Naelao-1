import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./api/core", () => ({ API_URL: "https://api.test", apiFetch: vi.fn(async () => ({ ticket: "t1", tenant_id: "o1" })) }));
const { watchGroupChat } = await import("./realtime");

const sockets: FakeSocket[] = [];
class FakeSocket {
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(public url: URL) { sockets.push(this); }
  close() {}
  say(message: unknown) { this.onmessage?.({ data: JSON.stringify(message) }); }
}

// D20.M3.3: after a reconnect the hub is asked for what was missed.
describe("watchGroupChat catch-up", () => {
  beforeEach(() => { vi.useFakeTimers(); sockets.length = 0; vi.stubGlobal("WebSocket", FakeSocket); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it("sends the last sequence number on reconnect and reads the chat again when the gap is too old", async () => {
    const onMessage = vi.fn();
    const stop = watchGroupChat("s1", "chat-1", { sessionToken: "x", endUserId: "u1" } as never, onMessage);
    await vi.advanceTimersByTimeAsync(0);
    expect(sockets[0]!.url.searchParams.has("lastSeq")).toBe(false);
    sockets[0]!.say({ event: "chat.message", seq: 7, data: { session_id: "chat-1" } });
    sockets[0]!.onclose?.();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(sockets[1]!.url.searchParams.get("lastSeq")).toBe("7");
    sockets[1]!.say({ event: "resync_required", data: { latestSeq: 1200 } });
    expect(onMessage).toHaveBeenCalledTimes(2);
    stop();
  });
});
