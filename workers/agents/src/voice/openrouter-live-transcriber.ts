import { errorLabel } from "@naelao/http";
import type { Transcriber, TranscriberSession, TranscriberSessionOptions } from "agents/voice";

const SAMPLE_RATE = 16_000;
const BYTES_PER_SECOND = SAMPLE_RATE * 2;
const MAX_UTTERANCE_MS = 20_000;
const MAX_UTTERANCE_BYTES = (BYTES_PER_SECOND * MAX_UTTERANCE_MS) / 1000;
/** Utterances that may wait behind the one being transcribed (D13.M2.1). Overflow is dropped, not fatal. */
const MAX_QUEUED_UTTERANCES = 3;
/** Turn-end silence presets per bot (Ruling R-E8: normal is the default). */
export const END_SILENCE_PRESETS_MS = Object.freeze({ fast: 400, normal: 650, patient: 900 });
const END_SILENCE_MS = END_SILENCE_PRESETS_MS.normal;
const MIN_VOICE_MS = 120;
/** Absolute floor: quieter than this is never speech, whatever the adapted noise floor. */
const MIN_SPEECH_RMS = 300;
/** Speech must be this many times louder than the adapted noise floor. */
const SPEECH_FLOOR_RATIO = 3;
/** Once speaking, quieter parts of words still count: a lower ratio over the last few frames' mean level, for a short
 *  time after the last speech. The start of speech keeps SPEECH_FLOOR_RATIO. Measured by scripts/qa/vad-bench.mjs. */
const STAY_FLOOR_RATIO = 1.8;
const STAY_MS = 300;
const STAY_FRAMES = 3;
/** Window over which the noise floor is tracked (10th percentile of frame RMS). */
const NOISE_WINDOW_MS = 2_000;
/** The adapted floor is only trusted after this much audio; before that the absolute minimum decides. */
const NOISE_WARMUP_MS = 500;

export interface UtteranceTranscriber {
  transcribe(input: { requestId: string; data: string; format: "wav"; signal?: AbortSignal }): Promise<string>;
}
export interface LiveTranscriberOptions {
  provider: UtteranceTranscriber;
  requestId(): string;
  now?: () => number;
  /** Silence that ends a turn; one of END_SILENCE_PRESETS_MS. Defaults to normal (650 ms). */
  endSilenceMs?: number;
}

export function wav(pcm: Uint8Array): Uint8Array {
  const header = new Uint8Array(44);
  const view = new DataView(header.buffer);
  const text = (at: number, value: string) => { for (let i = 0; i < value.length; i++) header[at + i] = value.charCodeAt(i); };
  text(0, "RIFF"); view.setUint32(4, 36 + pcm.byteLength, true); text(8, "WAVE"); text(12, "fmt ");
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, SAMPLE_RATE, true); view.setUint32(28, BYTES_PER_SECOND, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true); text(36, "data"); view.setUint32(40, pcm.byteLength, true);
  const result = new Uint8Array(header.byteLength + pcm.byteLength); result.set(header); result.set(pcm, header.byteLength); return result;
}
export function base64(bytes: Uint8Array): string {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  return btoa(binary);
}
function rms(pcm: Uint8Array): number {
  if (pcm.byteLength < 2) return 0;
  const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  let sum = 0; const count = Math.floor(pcm.byteLength / 2);
  for (let i = 0; i < count; i++) { const sample = view.getInt16(i * 2, true); sum += sample * sample; }
  return Math.sqrt(sum / count);
}
/** Tracks the noise floor as the 10th percentile of frame RMS over the last two seconds. Speech starts only
 * well above that floor and above the absolute minimum, and is held a little more easily than it starts. */
export function noiseTracker() {
  const frames: Array<{ time: number; level: number }> = [];
  let lastSpeech = -Infinity;
  return (time: number, level: number): boolean => {
    frames.push({ time, level });
    while (frames.length && frames[0]!.time < time - NOISE_WINDOW_MS) frames.shift();
    const sorted = frames.map(f => f.level).sort((a, b) => a - b);
    const warmed = time - frames[0]!.time >= NOISE_WARMUP_MS;
    const floor = warmed ? sorted[Math.floor(0.1 * (sorted.length - 1))] ?? 0 : 0;
    const staying = time - lastSpeech <= STAY_MS;
    const recent = staying ? frames.slice(-STAY_FRAMES) : [];
    const heard = staying ? recent.reduce((sum, frame) => sum + frame.level, 0) / recent.length : level;
    // The frame itself must still be audible, so the mean never carries speech into real silence.
    const speech = heard > floor * (staying ? STAY_FLOOR_RATIO : SPEECH_FLOOR_RATIO) && level > MIN_SPEECH_RMS;
    if (speech) lastSpeech = time;
    return speech;
  };
}

/** Continuous PCM adapter for OpenRouter's complete-WAV transcription requests. It keeps at most
 * one active and one queued utterance in memory and never saves raw call audio to storage. */
export class OpenRouterLiveTranscriber implements Transcriber {
  constructor(private readonly options: LiveTranscriberOptions) {}
  createSession(sessionOptions: TranscriberSessionOptions): TranscriberSession {
    const now = this.options.now ?? Date.now;
    const endSilenceMs = this.options.endSilenceMs ?? END_SILENCE_MS;
    const isSpeech = noiseTracker();
    let active: Uint8Array[] = [], activeBytes = 0, activeStart = 0, lastVoice = 0, voiceBytes = 0;
    let queued: Array<{ chunks: Uint8Array[]; size: number }> = [], processing = false, closed = false;
    const requests = new Set<AbortController>();
    const fail = (reason: string) => sessionOptions.onFatalError?.(new Error(reason));
    const copy = (chunk: ArrayBuffer) => new Uint8Array(chunk.slice(0));
    const append = (target: Uint8Array[], chunk: Uint8Array) => target.push(chunk);
    const dispatch = async (chunks: Uint8Array[], size: number) => {
      if (size < (BYTES_PER_SECOND * MIN_VOICE_MS) / 1000) return;
      const pcm = new Uint8Array(size); let offset = 0;
      for (const chunk of chunks) { pcm.set(chunk, offset); offset += chunk.byteLength; }
      const payload = base64(wav(pcm));
      const controller = new AbortController(); requests.add(controller);
      const deadline = setTimeout(() => controller.abort(), 20_000);
      const sent = Date.now();
      try {
        const text = await this.options.provider.transcribe({ requestId: this.options.requestId(), data: payload, format: "wav", signal: controller.signal });
        console.log(`voice timing: recognition_ms=${Date.now() - sent} audio_bytes=${size}`);
        if (!closed && text.trim()) sessionOptions.onUtterance?.(text.slice(0, 2_000));
      } catch (error) {
        // The caller only hears that recognition dropped; the operator needs the refusal itself.
        console.warn("voice transcription failed:", errorLabel(error));
        if (!closed) fail("openrouter_transcription_unavailable");
      }
      finally { clearTimeout(deadline); requests.delete(controller); }
    };
    const drain = async () => {
      if (processing || closed) return;
      processing = true;
      try {
        while (!closed) {
          const next = queued.shift();
          if (!next) break;
          await dispatch(next.chunks, next.size);
        }
      } finally { processing = false; }
    };
    const finish = () => {
      if (!activeBytes) return;
      const chunks = active, size = activeBytes;
      active = []; activeBytes = 0; activeStart = 0; lastVoice = 0; voiceBytes = 0;
      // A busy transcriber must not end the call: keep the oldest waiting speech in order and
      // drop only the utterance that arrives when the queue is already full.
      if (queued.length >= MAX_QUEUED_UTTERANCES) return;
      queued.push({ chunks, size });
      void drain();
    };
    return {
      feed(chunk: ArrayBuffer) {
        if (closed || !chunk.byteLength) return;
        // A malformed frame is dropped and counted; the session stays alive (D13.M1.2).
        if (chunk.byteLength % 2 || chunk.byteLength > BYTES_PER_SECOND) return;
        const bytes = copy(chunk), time = now(), isVoice = isSpeech(time, rms(bytes));
        if (isVoice) {
          if (!activeBytes) { activeStart = time; sessionOptions.onSpeechStart?.(); }
          lastVoice = time; voiceBytes += bytes.byteLength;
        }
        if (!activeBytes && !isVoice) return;
        if (activeBytes + bytes.byteLength > MAX_UTTERANCE_BYTES) { finish(); if (!isVoice) return; activeStart = time; lastVoice = time; voiceBytes = bytes.byteLength; }
        append(active, bytes); activeBytes += bytes.byteLength;
        if (activeBytes >= MAX_UTTERANCE_BYTES || time - activeStart >= MAX_UTTERANCE_MS) finish();
        else if (lastVoice && time - lastVoice >= endSilenceMs) finish();
      },
      close() { closed = true; for (const request of requests) request.abort(); requests.clear(); active = []; queued = []; activeBytes = 0; },
    };
  }
}

export const openRouterLiveTranscriberLimits = Object.freeze({ SAMPLE_RATE, MAX_UTTERANCE_MS, MAX_UTTERANCE_BYTES, END_SILENCE_MS, MIN_VOICE_MS, MIN_SPEECH_RMS, SPEECH_FLOOR_RATIO, NOISE_WINDOW_MS });
