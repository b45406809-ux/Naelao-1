import { describe, it, expect, vi } from "vitest";
import { synthesizeVoicePcm } from "./pcm-speech.js";

const media = (bytes: Uint8Array) => ({ synthesize: vi.fn(async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer) });

describe("telephone/browser PCM synthesis", () => {
  it("requests raw 16 kHz PCM16 from OpenRouter speech and returns exact audio bytes", async () => {
    const m = media(new Uint8Array([1, 2, 3, 4]));
    const audio = await synthesizeVoicePcm(m, "Hello");
    expect(new Uint8Array(audio)).toEqual(new Uint8Array([1, 2, 3, 4]));
    expect(m.synthesize).toHaveBeenCalledWith("Hello", expect.objectContaining({ format: "pcm16", sampleRate: 16000 }));
  });
  it.each([
    new Uint8Array(),
    new Uint8Array([1]),
    new TextEncoder().encode("RIFF0000"),
    new TextEncoder().encode("ID3000"),
  ])("rejects invalid or wrapped audio", async (bytes) => {
    await expect(synthesizeVoicePcm(media(bytes), "Hello")).rejects.toThrow("voice_audio_format_invalid");
  });
  it("rejects oversized audio without sending it to the caller", async () => {
    await expect(synthesizeVoicePcm(media(new Uint8Array(8 * 1024 * 1024 + 2)), "Hello")).rejects.toThrow("voice_audio_size_limit");
  });
});
