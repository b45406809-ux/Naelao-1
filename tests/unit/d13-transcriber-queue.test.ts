// D13.8.2 / D13.M1.2 / D13.M2.1: bad frames and a busy transcriber must not end the call.
// One utterance is transcribed at a time; up to three more wait in order (D13.M2.1).
import { describe, expect, it, vi } from "vitest";
import { OpenRouterLiveTranscriber } from "../../workers/agents/src/voice/openrouter-live-transcriber.js";

function pcm(amplitude: number, samples = 320): ArrayBuffer {
  const bytes = new Uint8Array(samples * 2), view = new DataView(bytes.buffer);
  for (let i = 0; i < samples; i++) view.setInt16(i * 2, amplitude, true);
  return bytes.buffer;
}

/** One 20 ms voiced frame group followed by enough silence to end the turn (650 ms). */
function feedUtterance(session: { feed(chunk: ArrayBuffer): void }, clock: { now: number }) {
  for (let n = 0; n < 30; n++) { session.feed(pcm(0)); clock.now += 20; }
  for (let n = 0; n < 8; n++) { session.feed(pcm(1200)); clock.now += 20; }
  for (let n = 0; n < 34; n++) { session.feed(pcm(0)); clock.now += 20; }
}

describe("D13.8.2 live transcriber resilience", () => {
  it("drops an odd-length frame without ending the session", async () => {
    const clock = { now: 0 };
    const provider = { transcribe: vi.fn(async () => "hello") };
    const transcript = vi.fn();
    const fatal = vi.fn();
    const session = new OpenRouterLiveTranscriber({ provider, requestId: () => "r", now: () => clock.now })
      .createSession({ onUtterance: transcript, onFatalError: fatal });
    session.feed(new Uint8Array([1, 2, 3]).buffer);
    feedUtterance(session, clock);
    await vi.waitFor(() => expect(transcript).toHaveBeenCalledWith("hello"));
    expect(fatal).not.toHaveBeenCalled();
    session.close();
  });

  it("drops a frame longer than one second without ending the session", async () => {
    const clock = { now: 0 };
    const provider = { transcribe: vi.fn(async () => "hello") };
    const transcript = vi.fn();
    const fatal = vi.fn();
    const session = new OpenRouterLiveTranscriber({ provider, requestId: () => "r", now: () => clock.now })
      .createSession({ onUtterance: transcript, onFatalError: fatal });
    session.feed(pcm(1200, 16_001));
    feedUtterance(session, clock);
    await vi.waitFor(() => expect(transcript).toHaveBeenCalledWith("hello"));
    expect(fatal).not.toHaveBeenCalled();
    session.close();
  });

  it("queues three utterances behind an in-flight one, keeps order, and does not end the call on a fourth", async () => {
    const clock = { now: 0 };
    const resolvers: Array<(text: string) => void> = [];
    const provider = {
      transcribe: vi.fn(() => new Promise<string>((resolve) => { resolvers.push(resolve); })),
    };
    const transcript = vi.fn();
    const fatal = vi.fn();
    const session = new OpenRouterLiveTranscriber({ provider, requestId: () => "r", now: () => clock.now })
      .createSession({ onUtterance: transcript, onFatalError: fatal });
    for (let i = 0; i < 5; i++) feedUtterance(session, clock);
    await vi.waitFor(() => expect(provider.transcribe).toHaveBeenCalledTimes(1));
    expect(fatal).not.toHaveBeenCalled();
    // Let each request finish in turn; the three queued utterances follow the first one in order.
    for (let i = 1; i <= 4; i++) {
      await vi.waitFor(() => expect(resolvers.length).toBeGreaterThanOrEqual(i));
      resolvers[i - 1]!(`u${i}`);
    }
    await vi.waitFor(() => expect(transcript).toHaveBeenCalledTimes(4));
    expect(transcript.mock.calls.map(([text]) => text)).toEqual(["u1", "u2", "u3", "u4"]);
    expect(fatal).not.toHaveBeenCalled();
    session.close();
  });
});
