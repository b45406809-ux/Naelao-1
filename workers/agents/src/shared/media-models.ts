/**
 * Media model ids (embeddings, speech, vision). Every one is an OpenRouter model: nothing in the
 * agents worker uses the Workers AI binding any more. Defaults, allowed lists and validation live in
 * `@naelao/billing-core` (media-models.ts); this module adapts them to the agents worker.
 */
import {
  DEFAULT_EMBEDDING_MODEL, DEFAULT_MEDIA_STT_MODEL, DEFAULT_TTS_MODEL, DEFAULT_VISION_MODEL, resolveMediaModels,
} from "@naelao/billing-core";

export const MEDIA_DEFAULT_EMBEDDING_MODEL = DEFAULT_EMBEDDING_MODEL; // 768 dims, same model as before
export const MEDIA_DEFAULT_STT_MODEL = DEFAULT_MEDIA_STT_MODEL;
export const MEDIA_DEFAULT_TTS_MODEL = DEFAULT_TTS_MODEL;
export const MEDIA_DEFAULT_VISION_MODEL = DEFAULT_VISION_MODEL;

export interface MediaModels {
  embeddingModel: string;
  sttModel: string;
  ttsModel: string;
  visionModel: string;
}

export const DEFAULT_MEDIA_MODELS: MediaModels = Object.freeze({
  embeddingModel: MEDIA_DEFAULT_EMBEDDING_MODEL,
  sttModel: MEDIA_DEFAULT_STT_MODEL,
  ttsModel: MEDIA_DEFAULT_TTS_MODEL,
  visionModel: MEDIA_DEFAULT_VISION_MODEL,
});

/** Per-Space overrides from `productConfig.modelConfig`, validated against billing-core's lists;
 *  anything invalid falls back to the default (never to a Workers AI id). */
export function mediaModelsFromConfig(modelConfig: Record<string, unknown> | null | undefined): MediaModels {
  const c = modelConfig ?? {};
  const str = (v: unknown) => (typeof v === "string" ? v : undefined);
  const r = resolveMediaModels({ embeddingModel: str(c["embeddingModel"]), sttModel: str(c["sttModel"]), ttsModel: str(c["ttsModel"]), visionModel: str(c["visionModel"]) });
  return { embeddingModel: r.embeddingModel, sttModel: r.sttModel, ttsModel: r.ttsModel, visionModel: r.visionModel };
}

/** Reads `productConfig.modelConfig` out of a Space's `config_json`; never throws. */
export function mediaModelsFromConfigJson(configJson: string | null | undefined): MediaModels {
  try {
    const parsed = JSON.parse(configJson || "{}") as { productConfig?: { modelConfig?: Record<string, unknown> } };
    return mediaModelsFromConfig(parsed.productConfig?.modelConfig);
  } catch {
    return { ...DEFAULT_MEDIA_MODELS };
  }
}
