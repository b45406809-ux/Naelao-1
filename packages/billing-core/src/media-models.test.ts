import { describe, expect, it } from "vitest";
import {
  ALLOWED_MODELS,
  DEFAULT_EMBEDDING_MODEL,
  DEFAULT_KNOWLEDGE_EMBEDDING_MODEL,
  DEFAULT_MEDIA_STT_MODEL,
  DEFAULT_TTS_MODEL,
  DEFAULT_VISION_MODEL,
  DEFAULT_WORKING_MODEL,
  EMBEDDING_MODELS,
  GLM_5_3_FLASH_MODEL,
  UTILITY_MODEL,
  OPENROUTER_WORKING_MODEL,
  defaultModelForPlan,
  findInvalidMediaModelField,
  resolveMediaModels,
} from "./index.js";

describe("chat defaults", () => {
  it("every default is GLM 5.3 Flash on OpenRouter and the list is OpenRouter-only", () => {
    expect(GLM_5_3_FLASH_MODEL).toBe("openrouter/z-ai/glm-5.3-flash");
    for (const m of [DEFAULT_WORKING_MODEL, UTILITY_MODEL, OPENROUTER_WORKING_MODEL, DEFAULT_VISION_MODEL]) {
      expect(m).toBe(GLM_5_3_FLASH_MODEL);
    }
    for (const plan of ["free", "growth", "business", "enterprise"]) expect(defaultModelForPlan(plan)).toBe(GLM_5_3_FLASH_MODEL);
    expect(ALLOWED_MODELS[0]).toBe(GLM_5_3_FLASH_MODEL);
    expect(ALLOWED_MODELS.every((m) => m.startsWith("openrouter/"))).toBe(true);
  });
});

describe("resolveMediaModels", () => {
  it("returns the cheap defaults", () => {
    expect(resolveMediaModels()).toEqual({
      embeddingModel: DEFAULT_EMBEDDING_MODEL,
      knowledgeEmbeddingModel: DEFAULT_KNOWLEDGE_EMBEDDING_MODEL,
      sttModel: DEFAULT_MEDIA_STT_MODEL,
      ttsModel: DEFAULT_TTS_MODEL,
      visionModel: DEFAULT_VISION_MODEL,
    });
    expect(EMBEDDING_MODELS[DEFAULT_EMBEDDING_MODEL]!.dimensions).toBe(768);
    expect(EMBEDDING_MODELS[DEFAULT_KNOWLEDGE_EMBEDDING_MODEL]!.dimensions).toBe(1024);
  });

  it("accepts valid overrides and only same-dimension embeddings", () => {
    const r = resolveMediaModels({
      embeddingModel: "openrouter/thenlper/gte-base",
      knowledgeEmbeddingModel: "openrouter/baai/bge-m3",
      sttModel: "openrouter/mistralai/voxtral-small-24b-2507",
      ttsModel: "openrouter/openai/gpt-audio",
      visionModel: "openrouter/google/gemma-3-12b-it",
    });
    expect(r.embeddingModel).toBe("openrouter/thenlper/gte-base");
    expect(r.knowledgeEmbeddingModel).toBe("openrouter/baai/bge-m3");
    expect(r.sttModel).toBe("openrouter/mistralai/voxtral-small-24b-2507");
    // 1024-dim model in the 768 slot (and vice versa) falls back to the default.
    expect(resolveMediaModels({ embeddingModel: "openrouter/baai/bge-m3" }).embeddingModel).toBe(DEFAULT_EMBEDDING_MODEL);
    expect(resolveMediaModels({ knowledgeEmbeddingModel: "openrouter/thenlper/gte-base" }).knowledgeEmbeddingModel).toBe(DEFAULT_KNOWLEDGE_EMBEDDING_MODEL);
    expect(resolveMediaModels({ sttModel: "@cf/openai/whisper" }).sttModel).toBe(DEFAULT_MEDIA_STT_MODEL);
  });

  it("names the first invalid field", () => {
    expect(findInvalidMediaModelField({ sttModel: "nope" })).toBe("sttModel");
    expect(findInvalidMediaModelField({ embeddingModel: "openrouter/baai/bge-m3" })).toBe("embeddingModel");
    expect(findInvalidMediaModelField({ ttsModel: "openrouter/openai/gpt-audio" })).toBeUndefined();
    expect(findInvalidMediaModelField({})).toBeUndefined();
  });
});
