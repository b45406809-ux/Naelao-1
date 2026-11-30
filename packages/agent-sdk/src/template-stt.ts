// A template's dictation (speech-to-text) default. Data only: it NAMES an OpenRouter STT model id. It never carries a key,
// price or endpoint. Validated here against the FULL OpenRouter STT list (snapshot 2026-11-30); whether the buyer's plan may
// actually use that model is decided at activation (`workers/spaces/src/template-stt.ts`), which falls back to the plan
// default and reports why, the same degrade-with-a-reason behaviour as template runtime profiles.

/** Full OpenRouter STT list. Parity with @naelao/billing-core `STT_ALL_MODEL_IDS` is asserted in tests/unit/packages/stt-catalog.test.ts. */
export const TEMPLATE_STT_MODEL_IDS = [
  "assemblyai/universal-3-5-pro",
  "assemblyai/universal-3-6-pro",
  "deepgram/nova-3",
  "elevenlabs/scribe-v2",
  "elevenlabs/scribe-v2-medical",
  "fish-audio/transcribe-1",
  "fish-audio/transcribe-1-pro",
  "google/chirp-3",
  "google/gemini-3.5-transcribe",
  "meta/muse-voice-transcribe-1.0",
  "microsoft/mai-transcribe-1.5",
  "microsoft/mai-transcribe-2",
  "mistralai/voxtral-mini-3b-2507",
  "mistralai/voxtral-mini-transcribe",
  "mistralai/voxtral-mini-transcribe-3-0",
  "mistralai/voxtral-small-24b-2507-stt",
  "mistralai/voxtral-small-transcribe-3-0",
  "moondream/parakeet-ultra",
  "nvidia/nemotron-3.5-asr-streaming-multilingual-0.6b",
  "nvidia/nemotron-3.5-transcribe",
  "nvidia/parakeet-tdt-0.6b-v3",
  "openai/gpt-4o-mini-transcribe",
  "openai/gpt-4o-transcribe",
  "openai/gpt-transcribe",
  "openai/whisper-1",
  "openai/whisper-large-v3",
  "openai/whisper-large-v3-turbo",
  "qwen/qwen3-asr-0.6b",
  "qwen/qwen3-asr-1.7b",
  "x-ai/grok-stt-2.0"
] as const;
export type TemplateSttModelId = typeof TEMPLATE_STT_MODEL_IDS[number];

export interface TemplateStt {
  /** Default dictation model for the Space or Project created from this template. */
  defaultModel: string;
}

export function isTemplateSttModelId(value: unknown): value is TemplateSttModelId {
  return typeof value === "string" && (TEMPLATE_STT_MODEL_IDS as readonly string[]).includes(value);
}

export function validateTemplateStt(value: unknown): TemplateStt {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("template_stt_invalid");
  const raw = value as Record<string, unknown>;
  if (Object.keys(raw).some(key => key !== "defaultModel")) throw new Error("template_stt_invalid");
  if (!isTemplateSttModelId(raw.defaultModel)) throw new Error("template_stt_model_unknown");
  return { defaultModel: raw.defaultModel };
}
