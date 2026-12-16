// D13.8.4 / D13.M4.1: streaming TTS forwards audio as it arrives, and the 24 kHz -> 16 kHz
// resampler low-passes before decimating so that energy above 8 kHz does not alias in-band.
import { describe, expect, it, vi } from "vitest";
import { OpenRouterLiveTTS, resample24kTo16k } from "../../workers/agents/src/voice/openrouter-live-tts.js";

function pcmBytes(samples: number, value: (i: number) => number): Uint8Array {
  const bytes = new Uint8Array(samples * 2), view = new DataView(bytes.buffer);
  for (let i = 0; i < samples; i++) view.setInt16(i * 2, Math.round(value(i)), true);
  return bytes;
}
function rmsOf(bytes: Uint8Array): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let sum = 0; const n = bytes.byteLength / 2;
  for (let i = 0; i < n; i++) { const s = view.getInt16(i * 2, true); sum += s * s; }
  return Math.sqrt(sum / n);
}

describe("D13.8.4 streaming TTS and resampling", () => {
  it("forwards the first audio chunk before the provider has produced the rest", async () => {
    let push!: (bytes: Uint8Array) => void;
    let close!: () => void;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) { push = (b) => controller.enqueue(b); close = () => controller.close(); },
    });
    const speak = vi.fn(async () => ({ stream }));
    const tts = new OpenRouterLiveTTS({ audio: { speak }, model: "m", voice: "v", speed: 1, requestId: () => "r" });
    const generator = tts.synthesizeStream!("Hello there.");
    push(new Uint8Array([1, 0, 2, 0]));
    const first = await generator.next();
    expect(first.done).toBe(false);
    expect([...new Uint8Array(first.value as ArrayBuffer)]).toEqual([1, 0, 2, 0]);
    push(new Uint8Array([3, 0]));
    close();
    const rest = await generator.next();
    expect([...new Uint8Array(rest.value as ArrayBuffer)]).toEqual([3, 0]);
    expect((await generator.next()).done).toBe(true);
  });

  it("splits a 2,500-character text into sentence chunks and streams each one without throwing", async () => {
    const sentence = "Your appointment with the team is confirmed for tomorrow afternoon. ";
    const text = sentence.repeat(40).trim();
    const speak = vi.fn(async () => ({ stream: new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new Uint8Array([1, 0])); c.close(); } }) }));
    const tts = new OpenRouterLiveTTS({ audio: { speak }, model: "m", voice: "v", speed: 1, requestId: () => "r" });
    const yielded: ArrayBuffer[] = [];
    for await (const chunk of tts.synthesizeStream!(text)) yielded.push(chunk);
    expect(speak.mock.calls.length).toBe(yielded.length);
    expect(yielded.length).toBeGreaterThan(1);
    for (const [input] of speak.mock.calls as unknown as Array<[{ text: string }]>) expect(input.text.length).toBeLessThanOrEqual(400);
  });

  it("attenuates a 10 kHz tone at 24 kHz by at least 30 dB before decimating to 16 kHz", () => {
    const tone = pcmBytes(2_400, (i) => 10_000 * Math.sin((2 * Math.PI * 10_000 * i) / 24_000));
    const out = new Uint8Array(resample24kTo16k(tone));
    const inputRms = rmsOf(tone);
    const outputRms = rmsOf(out.subarray(200, out.byteLength - 200));
    expect(outputRms).toBeLessThanOrEqual(inputRms * Math.pow(10, -30 / 20));
  });

  it("keeps an in-band 1 kHz tone at roughly its original level", () => {
    const tone = pcmBytes(2_400, (i) => 10_000 * Math.sin((2 * Math.PI * 1_000 * i) / 24_000));
    const out = new Uint8Array(resample24kTo16k(tone));
    const ratio = rmsOf(out.subarray(200, out.byteLength - 200)) / rmsOf(tone);
    expect(ratio).toBeGreaterThan(0.9);
    expect(ratio).toBeLessThan(1.1);
  });
});
