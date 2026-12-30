/**
 * Non-chat media models, all served by OpenRouter (owner decision: no Workers AI remains).
 * Embeddings, speech-to-text, text-to-speech and image reading each have a cheap default that a
 * Space (or a template) can override through `productConfig.modelConfig`. Dependency-free except
 * for the GLM constant.
 */
import { GLM_5_3_FLASH_MODEL } from "./openrouter-plan-catalog.js";
import { DEFAULT_STT_MODEL } from "./openrouter-stt-catalog.js";

/** Embedding models with the vector dimensions they produce. Dimensions must match the Vectorize
 *  index the slot writes to, so an override is only valid when it equals the slot default's. */
export const EMBEDDING_MODELS: Record<string, { dimensions: number }> = {
  "openrouter/baai/bge-base-en-v1.5": { dimensions: 768 },
  "openrouter/thenlper/gte-base": { dimensions: 768 },
  "openrouter/intfloat/e5-base-v2": { dimensions: 768 },
  "openrouter/sentence-transformers/all-mpnet-base-v2": { dimensions: 768 },
  "openrouter/baai/bge-large-en-v1.5": { dimensions: 1024 },
  "openrouter/thenlper/gte-large": { dimensions: 1024 },
  "openrouter/intfloat/e5-large-v2": { dimensions: 1024 },
  "openrouter/intfloat/multilingual-e5-large": { dimensions: 1024 },
  "openrouter/baai/bge-m3": { dimensions: 1024 },
};

/** Agent memory, scripts and the semantic cache (768-dim indexes). */
export const DEFAULT_EMBEDDING_MODEL = "openrouter/baai/bge-base-en-v1.5";
/** Knowledge / RAG (1024-dim index). Multilingual: see docs/quality/memory-bench.md, NMB-5. */
export const DEFAULT_KNOWLEDGE_EMBEDDING_MODEL = "openrouter/baai/bge-m3";

/** One speech-to-text default (D13.8.7): the dictation catalog's model, in the media settings' prefixed form. */
export const DEFAULT_MEDIA_STT_MODEL = `openrouter/${DEFAULT_STT_MODEL}`;

export const STT_MODELS = [
  DEFAULT_MEDIA_STT_MODEL,
  "openrouter/google/gemini-2.5-flash-lite",
  "openrouter/qwen/qwen3.8-omni-flash",
  "openrouter/mistralai/voxtral-small-24b-2507",
  "openrouter/xiaomi/mimo-v2.6-flash",
] as const;

export const TTS_MODELS = ["openrouter/openai/gpt-audio-mini", "openrouter/openai/gpt-audio"] as const;
export const DEFAULT_TTS_MODEL = "openrouter/openai/gpt-audio-mini";

export const VISION_MODELS = [
  GLM_5_3_FLASH_MODEL,
  "openrouter/google/gemini-2.5-flash-lite",
  "openrouter/google/gemma-3-12b-it",
] as const;
export const DEFAULT_VISION_MODEL: string = GLM_5_3_FLASH_MODEL;

export interface MediaModelConfig {
  embeddingModel?: string | undefined;
  knowledgeEmbeddingModel?: string | undefined;
  sttModel?: string | undefined;
  ttsModel?: string | undefined;
  visionModel?: string | undefined;
}

export interface ResolvedMediaModels {
  embeddingModel: string;
  knowledgeEmbeddingModel: string;
  sttModel: string;
  ttsModel: string;
  visionModel: string;
}

/** Field names a `modelConfig` may carry for media models. */
export const MEDIA_MODEL_FIELDS = ["embeddingModel", "knowledgeEmbeddingModel", "sttModel", "ttsModel", "visionModel"] as const;
export type MediaModelField = (typeof MEDIA_MODEL_FIELDS)[number];

/** Whether `value` is a valid choice for a media-model field. An embedding is valid only when its
 *  dimensions equal the default for that slot. */
export function isValidMediaModel(field: MediaModelField, value: unknown): boolean {
  if (typeof value !== "string") return false;
  switch (field) {
    case "embeddingModel":
      return EMBEDDING_MODELS[value]?.dimensions === EMBEDDING_MODELS[DEFAULT_EMBEDDING_MODEL]!.dimensions;
    case "knowledgeEmbeddingModel":
      return EMBEDDING_MODELS[value]?.dimensions === EMBEDDING_MODELS[DEFAULT_KNOWLEDGE_EMBEDDING_MODEL]!.dimensions;
    case "sttModel":
      return (STT_MODELS as readonly string[]).includes(value);
    case "ttsModel":
      return (TTS_MODELS as readonly string[]).includes(value);
    case "visionModel":
      return (VISION_MODELS as readonly string[]).includes(value);
  }
}

/** Returns the first media field of `config` that is present but invalid, or undefined. Absent
 *  (undefined/null) fields are valid. */
export function findInvalidMediaModelField(config: unknown): MediaModelField | undefined {
  if (!config || typeof config !== "object") return undefined;
  const record = config as Record<string, unknown>;
  for (const field of MEDIA_MODEL_FIELDS) {
    const value = record[field];
    if (value === undefined || value === null) continue;
    if (!isValidMediaModel(field, value)) return field;
  }
  return undefined;
}

/** Validated media models, falling back to the cheap defaults for anything absent or invalid. */
export function resolveMediaModels(modelConfig?: MediaModelConfig | null): ResolvedMediaModels {
  const pick = (field: MediaModelField, fallback: string): string => {
    const value = modelConfig?.[field];
    return value !== undefined && isValidMediaModel(field, value) ? value : fallback;
  };
  return {
    embeddingModel: pick("embeddingModel", DEFAULT_EMBEDDING_MODEL),
    knowledgeEmbeddingModel: pick("knowledgeEmbeddingModel", DEFAULT_KNOWLEDGE_EMBEDDING_MODEL),
    sttModel: pick("sttModel", DEFAULT_MEDIA_STT_MODEL),
    ttsModel: pick("ttsModel", DEFAULT_TTS_MODEL),
    visionModel: pick("visionModel", DEFAULT_VISION_MODEL),
  };
}
