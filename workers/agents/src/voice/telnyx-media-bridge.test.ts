import { describe, expect, it, vi } from "vitest";

vi.mock("./voice-ticket.js", () => ({ verifyOwnerVoiceTicket: async () => ({ phoneBindingId: "b", callSid: "c", nonce: "l", agentName: "a", expiresAt: 4_000_000_000, tenantId: "t", userId: "u", sessionId: "s" }) }));
vi.mock("../communications/live-calls.js", () => ({ liveCallAllowed: async () => true }));
import { handleTelnyxMediaStream } from "./telnyx-media-bridge.js";

class Socket extends EventTarget {
  static OPEN = 1;
  readyState = 1;
  binaryType = "";
  sent: Array<{ event?: string; type?: string }> = [];
  accept() {}
  close() { this.readyState = 3; }
  send(data: unknown) { if (typeof data === "string") this.sent.push(JSON.parse(data)); }
  receive(data: unknown) { this.dispatchEvent(Object.assign(new Event("message"), { data: typeof data === "string" || data instanceof ArrayBuffer ? data : JSON.stringify(data) })); }
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
/** 20 ms of 8 kHz mu-law, as Telnyx sends it: 0x00 is full scale, 0xff is silence. */
const frame = (loud: boolean) => ({ event: "media", media: { payload: Buffer.alloc(160, loud ? 0x00 : 0xff).toString("base64") } });

describe("D13.8.9 B15 barge-in on the phone", () => {
  it("clears the carrier's audio within 300 ms of the caller speaking, 50 times out of 50", async () => {
    const carrier = new Socket(), agent = new Socket(), server = new Socket();
    vi.stubGlobal("WebSocket", { OPEN: 1 });
    vi.stubGlobal("WebSocketPair", class { 0 = carrier; 1 = server; });
    const RealResponse = Response;
    vi.stubGlobal("Response", class extends RealResponse { constructor(body: BodyInit | null, init?: ResponseInit & { webSocket?: unknown }) { super(body, init?.status === 101 ? { status: 200 } : init); } });
    const env = {
      PLATFORM_DB: { prepare: () => ({ bind: () => ({ first: async () => ({ call_control_id: "call" }), run: async () => ({ meta: { changes: 1 } }) }) }) },
      OWNER_VOICE_AGENT: { idFromName: () => "id", get: () => ({ fetch: async () => ({ webSocket: agent }) }) },
    };
    await handleTelnyxMediaStream(new Request("https://agents.example/stream", { headers: { upgrade: "websocket" } }), env as never, "l", "token");
    server.receive({ event: "start", start: { stream_id: "stream", call_control_id: "call", media_format: { encoding: "PCMU", sample_rate: 8000, channels: 1 } } });
    await settle();

    const latencies: number[] = [];
    for (let turn = 0; turn < 50; turn++) {
      agent.receive(JSON.stringify({ type: "status", status: "speaking" }));
      agent.receive(new ArrayBuffer(32_000)); // one second of the assistant speaking
      server.receive(frame(false));
      await settle();
      const before = server.sent.filter((m) => m.event === "clear").length;
      let ms = 0;
      while (server.sent.filter((m) => m.event === "clear").length === before && ms < 1000) {
        server.receive(frame(true));
        ms += 20;
        await settle();
      }
      latencies.push(ms);
      server.receive(frame(false));
      await settle();
    }
    expect(latencies.sort((a, b) => a - b)[Math.ceil(50 * 0.95) - 1]).toBeLessThanOrEqual(300);
    expect(Math.max(...latencies)).toBe(60);
    expect(agent.sent.filter((m) => m.type === "interrupt")).toHaveLength(50);
    vi.unstubAllGlobals();
  });
});
