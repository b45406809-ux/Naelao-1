import { describe, expect, it } from "vitest";
import {
  BYOK_PROVIDER_KEY_FIELD,
  byokKeyFieldForModel,
  byokProviderForModel,
  canAuthenticateLlm,
  isCompatProviderModel,
  isOpenRouterModel,
  openRouterChatHeaders,
  openRouterChatUrl,
  openRouterKeyMissingError,
  openRouterModelId,
} from "../../workers/agents/src/shared/ai-client.js";
import { ALLOWED_MODELS, DEFAULT_WORKING_MODEL } from "../../packages/billing-core/src/models.js";

describe("OpenRouter-only model inference and BYOK contract", () => {
  it("uses the single OpenRouter credential for every curated chat model", () => {
    expect(BYOK_PROVIDER_KEY_FIELD).toEqual({ openrouter: "openRouterApiKey" });
    for (const model of ALLOWED_MODELS) {
      expect(isOpenRouterModel(model)).toBe(true);
      expect(byokProviderForModel(model)).toBe("openrouter");
      expect(byokKeyFieldForModel(model)).toBe("openRouterApiKey");
      expect(isCompatProviderModel(model)).toBe(true);
    }
    expect(DEFAULT_WORKING_MODEL).toBe("openrouter/z-ai/glm-5.3-flash");
  });

  it("does not route retired direct-provider model ids or Workers AI chat through BYOK", () => {
    for (const model of [
      "google-ai-studio/gemini-flash-latest",
      "groq/llama-3.3-70b-versatile",
      "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
      "claude-sonnet-4-6",
    ]) {
      expect(ALLOWED_MODELS).not.toContain(model);
      expect(isOpenRouterModel(model)).toBe(false);
      expect(byokProviderForModel(model)).toBeNull();
      expect(byokKeyFieldForModel(model)).toBeNull();
      expect(isCompatProviderModel(model)).toBe(false);
    }
  });

  it("authenticates only with an OpenRouter key and omits the header when it is absent", () => {
    expect(canAuthenticateLlm({ openRouterApiKey: "synthetic-openrouter-key" })).toBe(true);
    expect(canAuthenticateLlm({})).toBe(false);
    expect(openRouterChatHeaders({ openRouterApiKey: "synthetic-openrouter-key" })).toEqual({
      "content-type": "application/json",
      authorization: "Bearer synthetic-openrouter-key",
    });
    expect(openRouterChatHeaders({})).toEqual({ "content-type": "application/json" });
    expect(openRouterKeyMissingError()).toEqual({
      error_code: "openrouter_key_missing",
      message: "OpenRouter API key is not configured",
    });
  });

  it("uses the single OpenRouter chat endpoint and strips the stored provider prefix", () => {
    expect(openRouterChatUrl()).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(openRouterModelId(DEFAULT_WORKING_MODEL)).toBe("z-ai/glm-5.3-flash");
  });
});
