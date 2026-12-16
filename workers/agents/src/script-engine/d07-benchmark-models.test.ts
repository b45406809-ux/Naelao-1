import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// D07.8.7: live planner benchmarks use only the test model (GLM 5.3 Flash through OpenRouter on the
// cheapest provider), never another vendor's model.
describe("goal architecture benchmark models", () => {
  const source = readFileSync(fileURLToPath(new URL("./goal-architecture-benchmark.test.ts", import.meta.url)), "utf8");

  it("calls no Gemini or Groq endpoint", () => {
    expect(source).not.toMatch(/generativelanguage\.googleapis\.com|api\.groq\.com|GEMINI_|GROQ_/);
  });

  it("routes through OpenRouter with the cheapest-provider policy", () => {
    expect(source).toContain("openrouter.ai/api/v1/chat/completions");
    expect(source).toContain("GLM_5_3_FLASH_OPENROUTER_ID");
    expect(source).toContain("OPENROUTER_CHEAPEST_PROVIDER_ROUTING");
  });
});
