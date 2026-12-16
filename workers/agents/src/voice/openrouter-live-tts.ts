import type { StreamingTTSProvider, TTSProvider } from "agents/voice";

const MAX_PCM_BYTES = 8 * 1024 * 1024;
/** Hard cap on one caller request; longer answers are split before egress. */
const MAX_TTS_TEXT_CHARS = 10_000;
/** Largest text sent to the speech provider in one request (D13.M4.1). */
const MAX_TTS_CHUNK_CHARS = 400;

/** Windowed-sinc low-pass applied before 24 kHz -> 16 kHz decimation (D13.M4.1). The cutoff is
 * 7.2 kHz at a 24 kHz input, so content that would fold back into the 8 kHz telephony band is
 * attenuated by more than 30 dB. 31 Hamming-windowed taps; unity gain at DC. */
const LOWPASS_TAPS = (() => {
  const count = 31, cutoff = 0.3, half = (count - 1) / 2;
  const taps: number[] = [];
  for (let k = 0; k < count; k++) {
    const x = k - half;
    const sinc = x === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * x) / (Math.PI * x);
    taps.push(sinc * (0.54 - 0.46 * Math.cos((2 * Math.PI * k) / (count - 1))));
  }
  const sum = taps.reduce((a, b) => a + b, 0);
  return taps.map((t) => t / sum);
})();

export interface OpenRouterSpeechClient {
  speak(input: { model: string; requestId: string; text: string; voice: string; instructions?: string; speed: number; rate: 16000 | 24000; channels: 1; priceUsdPerMillionCharacters: number; signal?: AbortSignal }): Promise<{ stream: ReadableStream<Uint8Array> }>;
}

/**
 * Splits speech text at sentence ends, then at whitespace, so that no piece exceeds `max`
 * characters. A single unbroken run longer than `max` is cut at `max`.
 */
export function splitSpeechText(text: string, max: number): string[] {
  const sentences = text.match(/[^.!?]+[.!?]+\s*|[^.!?]+$/g) ?? [text];
  const pieces: string[] = [];
  let current = "";
  const pushCurrent = () => { if (current.trim()) pieces.push(current.trim()); current = ""; };
  for (const raw of sentences) {
    let sentence = raw.trim();
    while (sentence.length > max) {
      const cut = sentence.lastIndexOf(" ", max);
      const at = cut > 0 ? cut : max;
      if (current.length) pushCurrent();
      pieces.push(sentence.slice(0, at).trim());
      sentence = sentence.slice(at).trim();
    }
    if (!sentence) continue;
    const candidate = current ? `${current} ${sentence}` : sentence;
    if (candidate.length > max) { pushCurrent(); current = sentence; } else { current = candidate; }
  }
  pushCurrent();
  return pieces;
}

/** Low-pass filters 16-bit mono PCM at 24 kHz and decimates it to 16 kHz (2:3 ratio). */
export function resample24kTo16k(input: Uint8Array): ArrayBuffer {
  const count = Math.floor(input.byteLength / 2);
  const source = new DataView(input.buffer, input.byteOffset, input.byteLength);
  const samples = new Float64Array(count);
  for (let i = 0; i < count; i++) samples[i] = source.getInt16(i * 2, true);
  const half = (LOWPASS_TAPS.length - 1) / 2;
  const filtered = new Float64Array(count);
  for (let j = 0; j < count; j++) {
    let acc = 0;
    for (let k = 0; k < LOWPASS_TAPS.length; k++) {
      const index = j - k + half;
      if (index >= 0 && index < count) acc += LOWPASS_TAPS[k]! * samples[index]!;
    }
    filtered[j] = acc;
  }
  const targetCount = Math.floor((count * 2) / 3);
  const output = new Uint8Array(targetCount * 2), target = new DataView(output.buffer);
  for (let i = 0; i < targetCount; i++) {
    const position = i * 1.5, left = Math.floor(position), fraction = position - left;
    const a = filtered[left]!, b = filtered[Math.min(left + 1, count - 1)]!;
    target.setInt16(i * 2, Math.max(-32768, Math.min(32767, Math.round(a + (b - a) * fraction))), true);
  }
  return output.buffer;
}

/** Adapter for the Agents voice transport, which consumes bounded 16kHz mono PCM ArrayBuffers. */
export class OpenRouterLiveTTS implements TTSProvider, StreamingTTSProvider {
  constructor(private readonly options: { audio: OpenRouterSpeechClient; model: string; voice: string; instructions?: string; speed: number; priceUsdPerMillionCharacters?: number; requestId(): string; sampleRate?: 16000 | 24000 }) {}

  private validate(text: string, signal?: AbortSignal): string[] {
    if (signal?.aborted) throw new Error("voice_tts_cancelled");
    if (typeof text !== "string" || !text.trim() || text.length > MAX_TTS_TEXT_CHARS) throw new Error("voice_tts_text_invalid");
    return splitSpeechText(text.trim(), MAX_TTS_CHUNK_CHARS);
  }

  private async open(chunk: string, signal?: AbortSignal): Promise<ReadableStreamDefaultReader<Uint8Array>> {
    const { stream } = await this.options.audio.speak({
      model: this.options.model, voice: this.options.voice, speed: this.options.speed,
      ...(this.options.instructions ? { instructions: this.options.instructions } : {}),
      priceUsdPerMillionCharacters: this.options.priceUsdPerMillionCharacters ?? 15,
      rate: this.options.sampleRate ?? 16_000, channels: 1, requestId: this.options.requestId(), text: chunk,
      ...(signal ? { signal } : {}),
    });
    return stream.getReader();
  }

  /** Buffered synthesis: every sentence chunk is collected, then joined in order. */
  async synthesize(text: string, signal?: AbortSignal): Promise<ArrayBuffer | null> {
    const chunks = this.validate(text, signal);
    const pieces: ArrayBuffer[] = [];
    for (const chunk of chunks) {
      if (signal?.aborted) throw new Error("voice_tts_cancelled");
      pieces.push(await this.synthesizeChunk(chunk, signal));
    }
    if (signal?.aborted) throw new Error("voice_tts_cancelled");
    if (pieces.length === 1) return pieces[0]!;
    const total = pieces.reduce((sum, piece) => sum + piece.byteLength, 0);
    const joined = new Uint8Array(total);
    let offset = 0;
    for (const piece of pieces) { joined.set(new Uint8Array(piece), offset); offset += piece.byteLength; }
    return joined.buffer;
  }

  /** Streaming synthesis: 16 kHz audio is forwarded as each provider read arrives; 24 kHz audio is
   * resampled per sentence chunk, because the low-pass filter needs the whole chunk (D13.M4.1). */
  async *synthesizeStream(text: string, signal?: AbortSignal): AsyncGenerator<ArrayBuffer> {
    const chunks = this.validate(text, signal);
    const native = (this.options.sampleRate ?? 16_000) === 16_000;
    for (const chunk of chunks) {
      if (signal?.aborted) throw new Error("voice_tts_cancelled");
      const reader = await this.open(chunk, signal);
      const cancelOnAbort = () => { void reader.cancel().catch(() => {}); };
      signal?.addEventListener("abort", cancelOnAbort, { once: true });
      const parts: Uint8Array[] = [];
      let size = 0, carry: Uint8Array | null = null, finished = false;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (signal?.aborted) throw new Error("voice_tts_cancelled");
          if (done) break;
          size += value.byteLength;
          if (size > MAX_PCM_BYTES) throw new Error("voice_tts_size_limit");
          if (!native) { parts.push(value); continue; }
          let bytes = value;
          if (carry) { const merged = new Uint8Array(carry.byteLength + value.byteLength); merged.set(carry); merged.set(value, carry.byteLength); bytes = merged; carry = null; }
          if (bytes.byteLength % 2) { carry = bytes.slice(bytes.byteLength - 1); bytes = bytes.subarray(0, bytes.byteLength - 1); }
          if (bytes.byteLength) yield bytes.slice().buffer;
        }
        finished = true;
      } finally {
        signal?.removeEventListener("abort", cancelOnAbort);
        if (!finished) await reader.cancel().catch(() => {});
        reader.releaseLock();
      }
      if (signal?.aborted) throw new Error("voice_tts_cancelled");
      if (native) {
        if (carry || !size) throw new Error("voice_tts_pcm_invalid");
        continue;
      }
      const joined = new Uint8Array(size); let offset = 0;
      for (const part of parts) { joined.set(part, offset); offset += part.byteLength; }
      if (!size || size % 2) throw new Error("voice_tts_pcm_invalid");
      yield resample24kTo16k(joined);
    }
  }

  private async synthesizeChunk(text: string, signal?: AbortSignal): Promise<ArrayBuffer> {
    const reader = await this.open(text, signal);
    const chunks: Uint8Array[] = [];
    let size = 0;
    const cancelOnAbort = () => { void reader.cancel().catch(() => {}); };
    signal?.addEventListener("abort", cancelOnAbort, { once: true });
    try {
      while (true) {
        if (signal?.aborted) { await reader.cancel().catch(() => {}); throw new Error("voice_tts_cancelled"); }
        const { done, value } = await reader.read();
        // A cancel resolves a pending read as `done`; check the signal before treating that as
        // a successfully completed, billable utterance.
        if (signal?.aborted) throw new Error("voice_tts_cancelled");
        if (done) break;
        size += value.byteLength;
        if (size > MAX_PCM_BYTES) { await reader.cancel().catch(() => {}); throw new Error("voice_tts_size_limit"); }
        chunks.push(value);
      }
    } finally {
      signal?.removeEventListener("abort", cancelOnAbort);
      reader.releaseLock();
    }
    if (signal?.aborted) throw new Error("voice_tts_cancelled");
    if (!size || size % 2) throw new Error("voice_tts_pcm_invalid");
    const source = new Uint8Array(size); let offset = 0;
    for (const chunk of chunks) { source.set(chunk, offset); offset += chunk.byteLength; }
    // The Agents phone transport is fixed at 16 kHz. Microsoft speech models emit 24 kHz PCM.
    if (signal?.aborted) throw new Error("voice_tts_cancelled");
    if ((this.options.sampleRate ?? 16_000) === 16_000) return source.buffer;
    return resample24kTo16k(source);
  }
}
