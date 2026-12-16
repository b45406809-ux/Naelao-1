import { describe, expect, it } from "vitest";
import { NaelaoAgentDO } from "./NaelaoAgentDO.js";
import { projectLlmUsageEvent } from "./project-llm-usage.js";

const GLM = "openrouter/z-ai/glm-5.3-flash";

type Internals = { resolveFailoverChain(primary: string, key: string): Array<{ model: string; apiKey: string }> };

describe("no hidden Workers AI fallback", () => {
  it("the failover chain never contains an @cf/ model, whatever the environment configures", () => {
    const call = (NaelaoAgentDO.prototype as unknown as Internals).resolveFailoverChain;
    for (const env of [{}, { LLM_FALLBACK_MODEL: "@cf/meta/llama-3.3-70b-instruct-fp8-fast", OPENAI_API_KEY: "k", OPENAI_FALLBACK_MODEL: "@cf/x/y" }]) {
      const chain = call.call({ env }, GLM, "some-key");
      expect(chain).toEqual([]);
      expect(JSON.stringify(chain)).not.toContain("@cf/");
    }
  });

  it("openrouter model ids are attributed to the openrouter provider", () => {
    const event = projectLlmUsageEvent({ spaceId: "s", projectId: "p", runId: "r", modelId: GLM, tokens: 1, chargeMicros: 0, rateCardVersion: "v", payer: "platform" });
    expect(event["provider"]).toBe("openrouter");
  });
});
