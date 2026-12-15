/**
 * GENERATED snapshot of the OpenRouter speech-to-text catalog (`/api/v1/models?output_modalities=transcription`
 * plus `/models/<id>/endpoints`), fetched 2026-11-30. Method and sources: docs/research/openrouter-model-catalog-2026-11.md
 * section 6. For per-second models `usdPerSecond` is the cheapest endpoint price. For token-priced models
 * `usdPerSecond` is only a RESERVATION estimate (the real cost is settled from the response `usage.cost`).
 * `microsoft/mai-transcribe-*` prices look like a unit error upstream (0.1 and 0.36 USD per second) and are unverified.
 */
export interface SttCatalogRow {
  id: string; label: string; billing: "second" | "token"; usdPerSecond: number;
  usdInPer1M?: number; usdOutPer1M?: number; floorProvider: string; expires?: string;
}
export const STT_CATALOG_SNAPSHOT_DATE = "2026-11-30";
export const STT_CATALOG_ROWS: readonly SttCatalogRow[] = [
  { id: "assemblyai/universal-3-5-pro", label: "Universal-3.5 Pro", billing: "second", usdPerSecond: 8.33333e-05, floorProvider: "AssemblyAI" },
  { id: "assemblyai/universal-3-6-pro", label: "Universal-3.6 Pro", billing: "second", usdPerSecond: 8.33333e-05, floorProvider: "AssemblyAI" },
  { id: "deepgram/nova-3", label: "Nova-3", billing: "second", usdPerSecond: 7.166666667e-05, floorProvider: "Deepgram" },
  { id: "elevenlabs/scribe-v2", label: "Scribe v2", billing: "second", usdPerSecond: 6.111111111e-05, floorProvider: "ElevenLabs" },
  { id: "elevenlabs/scribe-v2-medical", label: "Scribe v2 Medical", billing: "second", usdPerSecond: 6.111111111e-05, floorProvider: "ElevenLabs" },
  { id: "fish-audio/transcribe-1", label: "Transcribe 1", billing: "second", usdPerSecond: 0.0001, floorProvider: "Fish Audio" },
  { id: "fish-audio/transcribe-1-pro", label: "Transcribe 1 Pro", billing: "second", usdPerSecond: 0.0001, floorProvider: "Fish Audio" },
  { id: "google/chirp-3", label: "Chirp 3", billing: "second", usdPerSecond: 0.0002666666667, floorProvider: "Google" },
  { id: "google/gemini-3.5-transcribe", label: "Gemini 3.5 Transcribe", billing: "token", usdPerSecond: 0.00002, usdInPer1M: 2, usdOutPer1M: 12, floorProvider: "Google AI Studio" },
  { id: "meta/muse-voice-transcribe-1.0", label: "Muse Voice Transcribe 1.0", billing: "second", usdPerSecond: 5e-05, floorProvider: "Meta" },
  { id: "microsoft/mai-transcribe-1.5", label: "MAI-Transcribe 1.5", billing: "second", usdPerSecond: 0.36, floorProvider: "Azure", expires: "2026-12-22" },
  { id: "microsoft/mai-transcribe-2", label: "MAI-Transcribe 2", billing: "second", usdPerSecond: 0.1, floorProvider: "Azure" },
  { id: "mistralai/voxtral-mini-3b-2507", label: "Voxtral Mini 3B 2507", billing: "second", usdPerSecond: 1.66667e-05, floorProvider: "DeepInfra" },
  { id: "mistralai/voxtral-mini-transcribe", label: "Voxtral Mini Transcribe", billing: "second", usdPerSecond: 5e-05, floorProvider: "Mistral" },
  { id: "mistralai/voxtral-mini-transcribe-3-0", label: "Voxtral Mini Transcribe 3", billing: "second", usdPerSecond: 5.83333e-05, floorProvider: "Mistral" },
  { id: "mistralai/voxtral-small-24b-2507-stt", label: "Voxtral Small 24B 2507 STT", billing: "second", usdPerSecond: 5e-05, floorProvider: "DeepInfra" },
  { id: "mistralai/voxtral-small-transcribe-3-0", label: "Voxtral Small Transcribe 3", billing: "second", usdPerSecond: 6.66667e-05, floorProvider: "Mistral" },
  { id: "moondream/parakeet-ultra", label: "Parakeet Ultra", billing: "second", usdPerSecond: 1.66667e-05, floorProvider: "PrimeIntellect" },
  { id: "nvidia/nemotron-3.5-asr-streaming-multilingual-0.6b", label: "Nemotron 3.5 ASR Streaming Multilingual 0.6B", billing: "second", usdPerSecond: 3.33e-06, floorProvider: "DeepInfra" },
  { id: "nvidia/nemotron-3.5-transcribe", label: "Nemotron 3.5 Transcribe", billing: "second", usdPerSecond: 1.66667e-05, floorProvider: "PrimeIntellect" },
  { id: "nvidia/parakeet-tdt-0.6b-v3", label: "Parakeet TDT 0.6B v3", billing: "second", usdPerSecond: 1.66667e-05, floorProvider: "PrimeIntellect" },
  { id: "openai/gpt-4o-mini-transcribe", label: "GPT-4o Mini Transcribe", billing: "token", usdPerSecond: 0.00002, usdInPer1M: 1.25, usdOutPer1M: 5, floorProvider: "OpenAI" },
  { id: "openai/gpt-4o-transcribe", label: "GPT-4o Transcribe", billing: "token", usdPerSecond: 0.00002, usdInPer1M: 2.5, usdOutPer1M: 10, floorProvider: "OpenAI" },
  { id: "openai/gpt-transcribe", label: "GPT Transcribe", billing: "second", usdPerSecond: 7.5e-05, floorProvider: "OpenAI" },
  { id: "openai/whisper-1", label: "Whisper 1", billing: "second", usdPerSecond: 0.0001, floorProvider: "OpenAI" },
  { id: "openai/whisper-large-v3", label: "Whisper Large V3", billing: "second", usdPerSecond: 7.5e-06, floorProvider: "DeepInfra" },
  { id: "openai/whisper-large-v3-turbo", label: "Whisper Large V3 Turbo", billing: "second", usdPerSecond: 3.33e-06, floorProvider: "DeepInfra" },
  { id: "qwen/qwen3-asr-0.6b", label: "Qwen3 ASR 0.6B", billing: "second", usdPerSecond: 3.33e-06, floorProvider: "PrimeIntellect" },
  { id: "qwen/qwen3-asr-1.7b", label: "Qwen3 ASR 1.7B", billing: "second", usdPerSecond: 7.5e-06, floorProvider: "PrimeIntellect" },
  { id: "x-ai/grok-stt-2.0", label: "Grok STT 2.0", billing: "second", usdPerSecond: 2.777777778e-05, floorProvider: "xAI" },
];
