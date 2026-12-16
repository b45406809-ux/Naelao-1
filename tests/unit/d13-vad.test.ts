// D13.8.3 / D13.M1.1: voice activity uses an adaptive noise floor and a configurable end-silence.
import { describe, expect, it, vi } from "vitest";
import { OpenRouterLiveTranscriber } from "../../workers/agents/src/voice/openrouter-live-transcriber.js";

const FRAME_MS = 20;
function pcm(amplitude: number, samples = 320): ArrayBuffer {
  const bytes = new Uint8Array(samples * 2), view = new DataView(bytes.buffer);
  for (let i = 0; i < samples; i++) view.setInt16(i * 2, amplitude, true);
  return bytes.buffer;
}
function tone1k(amplitude: number, samples = 320): ArrayBuffer {
  const bytes = new Uint8Array(samples * 2), view = new DataView(bytes.buffer);
  for (let i = 0; i < samples; i++) view.setInt16(i * 2, Math.round(amplitude * Math.sin((2 * Math.PI * 1000 * i) / 16_000)), true);
  return bytes.buffer;
}

describe("D13.8.3 adaptive voice activity", () => {
  it("reports speech onset at the first voiced frame after digital silence (±40 ms)", () => {
    const clock = { now: 0 };
    const onSpeechStart = vi.fn(() => starts.push(clock.now));
    const starts: number[] = [];
    const session = new OpenRouterLiveTranscriber({ provider: { transcribe: vi.fn(async () => "x") }, requestId: () => "r", now: () => clock.now })
      .createSession({ onSpeechStart });
    for (let n = 0; n < 50; n++) { session.feed(pcm(0)); clock.now += FRAME_MS; }
    const onset = clock.now;
    session.feed(pcm(1200));
    expect(starts).toHaveLength(1);
    expect(Math.abs(starts[0]! - onset)).toBeLessThanOrEqual(40);
    session.close();
  });

  it("does not treat a constant 1 kHz tone as speech once the noise floor has adapted (2 s)", () => {
    const clock = { now: 0 };
    const onSpeechStart = vi.fn();
    const session = new OpenRouterLiveTranscriber({ provider: { transcribe: vi.fn(async () => "x") }, requestId: () => "r", now: () => clock.now })
      .createSession({ onSpeechStart });
    // The first 500 ms are a warm-up where only the absolute minimum decides (a call can open with speech).
    for (let n = 0; n < 50; n++) { session.feed(tone1k(1200)); clock.now += FRAME_MS; }
    onSpeechStart.mockClear();
    for (let n = 0; n < 100; n++) { session.feed(tone1k(1200)); clock.now += FRAME_MS; }
    expect(onSpeechStart).not.toHaveBeenCalled();
    session.close();
  });

  it("uses a configured end-silence to finish a turn sooner than the 650 ms default", async () => {
    const run = async (endSilenceMs?: number) => {
      const clock = { now: 0 };
      const provider = { transcribe: vi.fn(async () => "ok") };
      const session = new OpenRouterLiveTranscriber({ provider, requestId: () => "r", now: () => clock.now, ...(endSilenceMs ? { endSilenceMs } : {}) })
        .createSession({ onUtterance: vi.fn() });
      for (let n = 0; n < 50; n++) { session.feed(pcm(0)); clock.now += FRAME_MS; }
      for (let n = 0; n < 8; n++) { session.feed(pcm(1200)); clock.now += FRAME_MS; }
      for (let n = 0; n < 25; n++) { session.feed(pcm(0)); clock.now += FRAME_MS; }
      await Promise.resolve(); await Promise.resolve();
      session.close();
      return provider.transcribe.mock.calls.length;
    };
    expect(await run(400)).toBe(1);
    expect(await run()).toBe(0);
  });
});
