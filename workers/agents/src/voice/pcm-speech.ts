import type { MediaClient } from "../shared/openrouter-media.js";
const MAX_AUDIO_BYTES = 8 * 1024 * 1024;
/** Twilio's adapter consumes raw 16 kHz mono PCM16, not a WAV/MP3 container. The model streams
 * 24 kHz PCM16 which MediaClient.synthesize resamples to 16 kHz. */
export async function synthesizeVoicePcm(
  media: Pick<MediaClient, "synthesize">,
  text: string,
  signal?: AbortSignal
): Promise<ArrayBuffer> {
  if (signal?.aborted) throw new Error("voice_turn_cancelled");
  const pcm = await media.synthesize(text.slice(0, 4000), { format: "pcm16", sampleRate: 16000, ...(signal ? { signal } : {}) });
  if (signal?.aborted) throw new Error("voice_turn_cancelled");
  if (!pcm.byteLength || pcm.byteLength % 2) throw new Error("voice_audio_format_invalid");
  if (pcm.byteLength > MAX_AUDIO_BYTES) throw new Error("voice_audio_size_limit");
  const head = new Uint8Array(pcm, 0, Math.min(4, pcm.byteLength));
  if (new TextDecoder().decode(head) === "RIFF" || new TextDecoder().decode(head.slice(0, 3)) === "ID3")
    throw new Error("voice_audio_format_invalid");
  return pcm;
}
