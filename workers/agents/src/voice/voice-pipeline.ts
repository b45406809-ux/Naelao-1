import type { VoiceAgentConfig, VoiceCallSummary } from "@naelao/agent-sdk";
import { GLM_5_3_FLASH_MODEL } from "@naelao/billing-core";
import { openRouterComplete } from "../shared/ai-client.js";
import { MEDIA_DEFAULT_STT_MODEL, MEDIA_DEFAULT_TTS_MODEL } from "../shared/media-models.js";
import type { MediaClient } from "../shared/openrouter-media.js";

// Speech models are OpenRouter models (see shared/media-models.ts); the Workers AI binding is gone.
export const WHISPER_MODEL = MEDIA_DEFAULT_STT_MODEL;
// The reply model is GLM 5.3 Flash called directly on OpenRouter; Workers AI is used here only for
// speech-to-text and text-to-speech.
export const VOICE_LLM_MODEL = GLM_5_3_FLASH_MODEL;
export const DEFAULT_TTS_MODEL = MEDIA_DEFAULT_TTS_MODEL;

// The voice adapter receives a completed utterance, not a full call recording. Keep both the
// provider payload and prompt memory bounded even if an ingress implementation misbehaves.
export const MAX_VOICE_FRAME_BYTES = 5 * 1024 * 1024;
export const MAX_VOICE_TURN_CHARS = 2_000;
export const MAX_VOICE_TRANSCRIPT_TURNS = 24;
const MAX_VOICE_PROMPT_CHARS = 12_000;

/** Speech/vision access (OpenRouter-backed). */
export type VoiceAi = MediaClient;

/** OpenRouter access for the reply model. A missing key fails the turn (`openrouter_key_missing`). */
export interface VoiceLlm {
  apiKey: string | undefined;
  fetcher?: typeof globalThis.fetch;
}

export interface VoiceTransport {
  sendAudio(audio: ReadableStream<Uint8Array> | ArrayBuffer): Promise<void>;
  stopAudio(): Promise<void>;
}

type Turn = VoiceCallSummary["transcript"][number];

/** One Cloudflare Calls participant. Frames are processed serially; new speech aborts TTS. */
export class VoiceSession {
  private transcript: Turn[] = [];
  private speaking = false;
  private generation = 0;

  constructor(
    readonly callSid: string,
    readonly callerId: string,
    private readonly ai: VoiceAi,
    private readonly transport: VoiceTransport,
    private readonly config: VoiceAgentConfig,
    private readonly llm: VoiceLlm = { apiKey: undefined },
  ) {}

  /** Called by the Calls audio-track handler after its VAD marks a complete utterance. */
  async receiveAudio(frame: ArrayBuffer, speechDetected = true): Promise<string | null> {
    if (!frame.byteLength) return null;
    if (frame.byteLength > MAX_VOICE_FRAME_BYTES) throw new Error("voice_audio_frame_too_large");
    if (speechDetected && this.speaking) await this.bargeIn();
    const ownGeneration = ++this.generation;
    const stt = await this.ai.transcribe(new Uint8Array(frame), "audio/wav");
    const utterance = stt.trim().slice(0, MAX_VOICE_TURN_CHARS);
    if (!utterance) return null;
    this.transcript.push({ role: "caller", text: utterance, at: new Date().toISOString() });
    // Bound retained transcript state and the prompt independently. The transcript remains useful
    // for an operator receipt, while old turns cannot cause unbounded model input or memory use.
    if (this.transcript.length > MAX_VOICE_TRANSCRIPT_TURNS) {
      this.transcript.splice(0, this.transcript.length - MAX_VOICE_TRANSCRIPT_TURNS);
    }
    const prompt = this.transcript.slice(-12).map((t) => `${t.role}: ${t.text}`).join("\n").slice(-MAX_VOICE_PROMPT_CHARS);
    const greeting = this.config.greeting.slice(0, MAX_VOICE_TURN_CHARS);
    const completion = await openRouterComplete({
      apiKey: this.llm.apiKey,
      model: VOICE_LLM_MODEL,
      system: `You are a telephone receptionist. Reply naturally in one or two short spoken sentences. Greeting: ${greeting}`,
      prompt,
      maxTokens: 120,
      lightThinking: true,
      ...(this.llm.fetcher ? { fetcher: this.llm.fetcher } : {}),
    });
    if (ownGeneration !== this.generation) return utterance;
    const reply = completion.text.trim();
    if (!reply) throw new Error("Voice model returned an empty response");
    this.transcript.push({ role: "assistant", text: reply, at: new Date().toISOString() });
    if (this.transcript.length > MAX_VOICE_TRANSCRIPT_TURNS) {
      this.transcript.splice(0, this.transcript.length - MAX_VOICE_TRANSCRIPT_TURNS);
    }
    const tts = await this.ai.synthesize(reply, { format: "wav", sampleRate: 24_000 });
    if (ownGeneration !== this.generation) return utterance;
    this.speaking = true;
    try { await this.transport.sendAudio(tts); }
    finally { if (ownGeneration === this.generation) this.speaking = false; }
    return utterance;
  }

  async bargeIn(): Promise<void> {
    ++this.generation;
    this.speaking = false;
    await this.transport.stopAudio();
  }

  getTranscript(): Turn[] { return this.transcript.map((turn) => ({ ...turn })); }
}
