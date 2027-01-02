/**
 * Embeddings, speech-to-text, text-to-speech and image reading, all directly on OpenRouter.
 * Nothing here touches the Workers AI binding. A missing key fails with `openrouter_key_missing`.
 *
 * Verification status: the embeddings request and the image/STT chat bodies follow OpenRouter's
 * documented OpenAI-compatible shapes. The TTS streaming-audio parser and the 24 kHz PCM16 output
 * format of `gpt-audio-mini` are implemented from the documented shape but are UNVERIFIED against
 * a live call (no live spend was made); they are isolated in `parseAudioStream` /
 * `resamplePcm16` with unit tests of the parsers.
 */
import { withPrivateHosts } from "@naelao/billing-core";
import { OPENROUTER_CHAT_COMPLETIONS_URL, OPENROUTER_KEY_MISSING_CODE, openRouterChatHeaders, openRouterChatRouting, openRouterModelId } from "./ai-client.js";
import { DEFAULT_MEDIA_MODELS, MEDIA_DEFAULT_STT_MODEL, type MediaModels } from "./media-models.js";

export const OPENROUTER_TRANSCRIPTIONS_URL = "https://openrouter.ai/api/v1/audio/transcriptions";
export const OPENROUTER_EMBEDDINGS_URL = "https://openrouter.ai/api/v1/embeddings";
const MAX_AUDIO_OUT_BYTES = 8 * 1024 * 1024;

export interface MediaCallOptions { signal?: AbortSignal | undefined }

export interface MediaClient {
  readonly models: MediaModels;
  /** Verbatim transcript of an audio clip. */
  transcribe(audio: Uint8Array, mimeType: string, opts?: MediaCallOptions & { languageHint?: string | undefined }): Promise<string>;
  /** Speech for `text`: a WAV file, or raw mono PCM16 at `sampleRate` (default 16 kHz). */
  synthesize(text: string, opts?: MediaCallOptions & { format?: "wav" | "pcm16"; sampleRate?: number; voice?: string }): Promise<ArrayBuffer>;
  /** Answer `prompt` about an image (OCR, description). */
  describeImage(mimeType: string, bytes: Uint8Array, prompt: string, opts?: MediaCallOptions & { maxTokens?: number }): Promise<string>;
  embed(texts: string[], opts?: MediaCallOptions): Promise<number[][]>;
}

export function base64Of(bytes: Uint8Array): string {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, Math.min(bytes.length, offset + 0x8000)));
  }
  return btoa(binary);
}

/** The `input_audio.format` name for a MIME type. wav and mp3 are the documented OpenRouter formats;
 *  the others are passed through for models that accept them (unverified). */
export function audioFormatForMime(mimeType: string): string {
  const mime = mimeType.toLowerCase().split(";")[0]!.trim();
  if (mime === "audio/wav" || mime === "audio/x-wav" || mime === "audio/wave") return "wav";
  if (mime === "audio/mpeg" || mime === "audio/mp3") return "mp3";
  if (mime === "audio/ogg") return "ogg";
  if (mime === "audio/webm") return "webm";
  if (mime === "audio/aac") return "aac";
  if (mime === "audio/mp4") return "m4a";
  if (mime === "audio/amr") return "amr";
  return "wav";
}

/** Wrap mono PCM16 little-endian samples in a WAV container. */
export function wavFromPcm16(pcm: Uint8Array, sampleRate: number): Uint8Array {
  const out = new Uint8Array(44 + pcm.length);
  const view = new DataView(out.buffer);
  const text = (offset: number, value: string) => { for (let i = 0; i < value.length; i++) out[offset + i] = value.charCodeAt(i); };
  text(0, "RIFF"); view.setUint32(4, 36 + pcm.length, true); text(8, "WAVE"); text(12, "fmt ");
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true); text(36, "data"); view.setUint32(40, pcm.length, true);
  out.set(pcm, 44);
  return out;
}

/** Linear-interpolation resample of mono PCM16 LE (e.g. 24 kHz model output -> 16 kHz for Twilio). */
export function resamplePcm16(pcm: Uint8Array, fromRate: number, toRate: number): Uint8Array {
  if (fromRate === toRate) return pcm;
  const samples = Math.floor(pcm.length / 2);
  const input = new Int16Array(samples);
  const view = new DataView(pcm.buffer, pcm.byteOffset, samples * 2);
  for (let i = 0; i < samples; i++) input[i] = view.getInt16(i * 2, true);
  const outLength = Math.floor((samples * toRate) / fromRate);
  const out = new Uint8Array(outLength * 2);
  const outView = new DataView(out.buffer);
  for (let i = 0; i < outLength; i++) {
    const position = (i * fromRate) / toRate;
    const index = Math.floor(position);
    const fraction = position - index;
    const a = input[index] ?? 0;
    const b = input[Math.min(index + 1, samples - 1)] ?? a;
    outView.setInt16(i * 2, Math.round(a + (b - a) * fraction), true);
  }
  return out;
}

function fromBase64(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Collect `choices[].delta.audio.data` base64 chunks from an OpenRouter SSE body. Throws the
 *  provider's own error frame text if one arrives. */
export function parseAudioStream(sse: string): Uint8Array {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (const rawLine of sse.split("\n")) {
    const line = rawLine.trim();
    if (!line.startsWith("data:")) continue;
    const payload = line.slice(5).trim();
    if (!payload || payload === "[DONE]") continue;
    let frame: { error?: { message?: string }; choices?: Array<{ delta?: { audio?: { data?: string } } }> };
    try { frame = JSON.parse(payload); } catch { continue; }
    if (frame.error) throw new Error(`openrouter_audio_error:${String(frame.error.message ?? "unknown").slice(0, 200)}`);
    for (const choice of frame.choices ?? []) {
      const data = choice.delta?.audio?.data;
      if (typeof data === "string" && data) {
        const bytes = fromBase64(data);
        size += bytes.length;
        if (size > MAX_AUDIO_OUT_BYTES) throw new Error("voice_audio_size_limit");
        chunks.push(bytes);
      }
    }
  }
  const out = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.length; }
  return out;
}

function textOfChat(data: unknown): string {
  const message = (data as { choices?: Array<{ message?: { content?: unknown } }> })?.choices?.[0]?.message?.content;
  if (typeof message === "string") return message.trim();
  if (Array.isArray(message)) return message.map((p) => (p && typeof p === "object" && typeof (p as { text?: unknown }).text === "string" ? (p as { text: string }).text : "")).join("").trim();
  return "";
}

export function createMediaClient(opts: { apiKey: string | undefined; models?: Partial<MediaModels> | undefined; fetcher?: typeof globalThis.fetch | undefined }): MediaClient {
  const models: MediaModels = { ...DEFAULT_MEDIA_MODELS, ...(opts.models ?? {}) };
  const doFetch: typeof globalThis.fetch = opts.fetcher ?? ((input, init) => globalThis.fetch(input, init));
  const headers = (): Record<string, string> => {
    if (!opts.apiKey) throw new Error(OPENROUTER_KEY_MISSING_CODE);
    return openRouterChatHeaders({ openRouterApiKey: opts.apiKey });
  };
  async function chat(body: Record<string, unknown>, signal?: AbortSignal): Promise<Response> {
    const init: RequestInit = { method: "POST", headers: headers(), body: JSON.stringify(withPrivateHosts({ ...body, ...openRouterChatRouting() })) };
    if (signal) init.signal = signal;
    const resp = await doFetch(OPENROUTER_CHAT_COMPLETIONS_URL, init);
    if (!resp.ok) { await resp.body?.cancel().catch(() => undefined); throw new Error(`openrouter_error:${resp.status}`); }
    return resp;
  }
  return {
    models,
    async transcribe(audio, mimeType, o) {
      const input_audio = { data: base64Of(audio), format: audioFormatForMime(mimeType) };
      // The default is a speech model, served by the transcriptions route; the other choices are chat models.
      if (models.sttModel === MEDIA_DEFAULT_STT_MODEL) {
        const init: RequestInit = { method: "POST", headers: headers(), body: JSON.stringify(withPrivateHosts({ model: openRouterModelId(models.sttModel), input_audio,
          ...(o?.languageHint ? { language: o.languageHint } : {}) })) };
        if (o?.signal) init.signal = o.signal;
        const heard = await doFetch(OPENROUTER_TRANSCRIPTIONS_URL, init);
        if (!heard.ok) { await heard.body?.cancel().catch(() => undefined); throw new Error(`openrouter_error:${heard.status}`); }
        const text = (await heard.json() as { text?: unknown }).text;
        return typeof text === "string" ? text.trim() : "";
      }
      const hint = o?.languageHint ? ` The language is ${o.languageHint}.` : "";
      const resp = await chat({
        model: openRouterModelId(models.sttModel), max_tokens: 4096, temperature: 0,
        messages: [{ role: "user", content: [
          { type: "text", text: `Transcribe this audio verbatim. Reply with only the transcript.${hint}` },
          { type: "input_audio", input_audio },
        ] }],
      }, o?.signal);
      return textOfChat(await resp.json());
    },
    async synthesize(text, o) {
      const format = o?.format ?? "wav";
      const targetRate = o?.sampleRate ?? 16_000;
      const resp = await chat({
        model: openRouterModelId(models.ttsModel), stream: true, modalities: ["text", "audio"],
        // pcm16 is requested in both cases (OpenAI streaming audio is 24 kHz mono PCM16); a WAV
        // container is added locally so the result does not depend on provider-side wav streaming.
        audio: { voice: o?.voice ?? "alloy", format: "pcm16" },
        messages: [{ role: "user", content: `Say exactly the following, and nothing else:\n${text.slice(0, 4000)}` }],
      }, o?.signal);
      const pcm24 = parseAudioStream(await resp.text());
      if (!pcm24.length || pcm24.length % 2) throw new Error("voice_audio_format_invalid");
      const pcm = resamplePcm16(pcm24, 24_000, targetRate);
      const out = format === "pcm16" ? pcm : wavFromPcm16(pcm, targetRate);
      return out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer;
    },
    async describeImage(mimeType, bytes, prompt, o) {
      const resp = await chat({
        model: openRouterModelId(models.visionModel), max_tokens: o?.maxTokens ?? 1024, temperature: 0,
        messages: [{ role: "user", content: [
          { type: "text", text: prompt },
          { type: "image_url", image_url: { url: `data:${mimeType};base64,${base64Of(bytes)}` } },
        ] }],
      }, o?.signal);
      return textOfChat(await resp.json());
    },
    async embed(texts, o) {
      const init: RequestInit = { method: "POST", headers: headers(), body: JSON.stringify(withPrivateHosts({ model: openRouterModelId(models.embeddingModel), input: texts })) };
      if (o?.signal) init.signal = o.signal;
      const resp = await doFetch(OPENROUTER_EMBEDDINGS_URL, init);
      if (!resp.ok) { await resp.body?.cancel().catch(() => undefined); throw new Error(`openrouter_error:${resp.status}`); }
      const data = (await resp.json() as { data?: Array<{ embedding?: number[]; index?: number }> }).data ?? [];
      return [...data].sort((a, b) => (a.index ?? 0) - (b.index ?? 0)).map((row) => row.embedding ?? []);
    },
  };
}
