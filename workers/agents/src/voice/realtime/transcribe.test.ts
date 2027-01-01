import { describe, expect, it } from "vitest";
import { wavPieces } from "./transcribe.js";

describe("owner speech for transcription", () => {
  it("turns 24 kHz chunks into 16 kHz WAV pieces of at most 20 seconds", () => {
    const second = btoa("\0".repeat(48_000));
    const pieces = wavPieces(Array.from({ length: 25 }, () => second));
    expect(pieces.map((piece) => atob(piece).length)).toEqual([44 + 20 * 32_000, 44 + 5 * 32_000]);
    expect(atob(pieces[0]!).slice(0, 4)).toBe("RIFF");
  });
});
