import { base64, wav } from "../openrouter-live-transcriber.js";

/** 20 seconds of 16 kHz 16-bit mono, the most one transcription request may carry. */
const PIECE_BYTES = 20 * 32_000;

/** The app's 24 kHz PCM16 chunks as 16 kHz WAV files in base64, each short enough for one request. */
export function wavPieces(chunks: string[]): string[] {
  const pcm = Uint8Array.from(chunks.map((chunk) => atob(chunk)).join(""), (char) => char.charCodeAt(0));
  const from = new DataView(pcm.buffer);
  const samples = Math.floor(Math.floor(pcm.length / 2) * 2 / 3);
  const out = new Uint8Array(samples * 2), to = new DataView(out.buffer);
  for (let i = 0; i < samples; i++) {
    // Two of every three samples: the value between the two nearest originals.
    const at = i * 1.5, left = Math.floor(at), right = Math.min(left + 1, Math.floor(pcm.length / 2) - 1);
    const a = from.getInt16(left * 2, true), b = from.getInt16(right * 2, true);
    to.setInt16(i * 2, Math.round(a + (b - a) * (at - left)), true);
  }
  const pieces: string[] = [];
  for (let start = 0; start < out.length; start += PIECE_BYTES) pieces.push(base64(wav(out.subarray(start, start + PIECE_BYTES))));
  return pieces;
}
