// D13.8.1 / D13.M4.1: a planner answer longer than the TTS provider cap must be split into
// sentence-sized requests instead of throwing `voice_tts_text_invalid` (finding 2, D13.1).
import { describe, expect, it, vi } from "vitest";
import { OpenRouterLiveTTS } from "../../workers/agents/src/voice/openrouter-live-tts.js";

function pcmStream(bytes: Uint8Array) {
  return new ReadableStream<Uint8Array>({ start(c) { c.enqueue(bytes); c.close(); } });
}

function longAnswer(chars: number): string {
  const sentence = "The calendar shows a dentist visit at nine and a team review after lunch. ";
  let text = "";
  while (text.length < chars) text += sentence;
  return text.slice(0, chars).trimEnd() + ".";
}

describe("D13.8.1 OpenRouter live TTS sentence chunking", () => {
  it("does not throw for a 3,000-character planner answer and sends only chunks of at most 400 characters", async () => {
    const speak = vi.fn(async (_input: { text: string }) => ({ stream: pcmStream(new Uint8Array([1, 0, 2, 0])) }));
    const tts = new OpenRouterLiveTTS({ audio: { speak }, model: "m", voice: "v", speed: 1, requestId: () => "r" });
    const result = await tts.synthesize(longAnswer(3_000));
    expect(result).toBeInstanceOf(ArrayBuffer);
    expect(speak.mock.calls.length).toBeGreaterThan(1);
    for (const [input] of speak.mock.calls) {
      expect(input.text.length).toBeGreaterThan(0);
      expect(input.text.length).toBeLessThanOrEqual(400);
    }
    // The chunks cover the whole answer in order.
    expect(speak.mock.calls.map(([input]) => input.text).join(" ").replace(/\s+/g, " ").trim())
      .toBe(longAnswer(3_000).replace(/\s+/g, " ").trim());
  });

  it("concatenates PCM from every chunk in order", async () => {
    let n = 0;
    const speak = vi.fn(async () => ({ stream: pcmStream(new Uint8Array([n++, 0])) }));
    const tts = new OpenRouterLiveTTS({ audio: { speak }, model: "m", voice: "v", speed: 1, requestId: () => "r" });
    const result = new Uint8Array((await tts.synthesize(longAnswer(1_000)))!);
    expect(result.byteLength).toBe(speak.mock.calls.length * 2);
    expect(result[0]).toBe(0);
    expect(result[2]).toBe(1);
  });

  it("keeps a short answer as a single provider request", async () => {
    const speak = vi.fn(async () => ({ stream: pcmStream(new Uint8Array([1, 0])) }));
    const tts = new OpenRouterLiveTTS({ audio: { speak }, model: "m", voice: "v", speed: 1, requestId: () => "r" });
    await tts.synthesize("Good morning.");
    expect(speak).toHaveBeenCalledOnce();
  });

  it("still rejects an empty or absurdly long text", async () => {
    const speak = vi.fn(async () => ({ stream: pcmStream(new Uint8Array([1, 0])) }));
    const tts = new OpenRouterLiveTTS({ audio: { speak }, model: "m", voice: "v", speed: 1, requestId: () => "r" });
    await expect(tts.synthesize("   ")).rejects.toThrow("voice_tts_text_invalid");
    await expect(tts.synthesize(longAnswer(20_000))).rejects.toThrow("voice_tts_text_invalid");
  });
});
