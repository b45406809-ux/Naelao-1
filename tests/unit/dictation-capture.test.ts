import { describe, expect, it } from "vitest";
import { DICTATION_AUDIO_CONSTRAINTS, DICTATION_MIME_CANDIDATES, dictationContentType, pickDictationMimeType } from "../../apps/shell/src/lib/dictation";
import { sttFormatForContentType } from "../../packages/billing-core/src/openrouter-stt-catalog";

// Mic capture encoding: the format the browser records must be one OpenRouter STT can decode, uploaded with its real type.
describe("dictation capture encoding", () => {
  it("Chrome/Firefox: Opus in WebM first", () => {
    expect(pickDictationMimeType((t) => t === "audio/webm;codecs=opus" || t === "audio/webm" || t === "audio/ogg;codecs=opus")).toBe("audio/webm;codecs=opus");
  });
  it("Firefox without webm opus: falls through to Ogg Opus", () => {
    expect(pickDictationMimeType((t) => t === "audio/ogg;codecs=opus")).toBe("audio/ogg;codecs=opus");
  });
  it("Safari/iOS: only MP4 works, and the old hard-coded audio/webm would have thrown", () => {
    const safari = (t: string) => t === "audio/mp4";
    expect(pickDictationMimeType(safari)).toBe("audio/mp4");
    expect(safari("audio/webm")).toBe(false);
  });
  it("nothing supported: undefined so MediaRecorder picks its own default", () => {
    expect(pickDictationMimeType(() => false)).toBeUndefined();
  });
  it("every candidate maps to a provider format", () => {
    for (const type of DICTATION_MIME_CANDIDATES) expect(sttFormatForContentType(type)).not.toBeNull();
  });
  it("uploads the recorder's real content type, falling back to the first chunk's, then webm", () => {
    expect(dictationContentType("audio/webm;codecs=opus", [])).toBe("audio/webm;codecs=opus");
    expect(dictationContentType("", [new Blob(["x"], { type: "audio/mp4" })])).toBe("audio/mp4");
    expect(dictationContentType("", [new Blob(["x"])])).toBe("audio/webm");
  });
  it("captures mono speech without forcing a sample rate", () => {
    expect(DICTATION_AUDIO_CONSTRAINTS).toMatchObject({ channelCount: 1, echoCancellation: true, noiseSuppression: true });
    expect(DICTATION_AUDIO_CONSTRAINTS).not.toHaveProperty("sampleRate");
  });
});
