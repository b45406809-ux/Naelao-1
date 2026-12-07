import { describe, expect, it } from "vitest";
import { boundReasonerRequestContext, MAX_REASONER_INPUT_TOKENS } from "./request-context-budget.js";

describe("complete reasoner request budget", () => {
  it("trims context fields while preserving the goal and valid JSON", () => {
    const payload = JSON.stringify({ goal: "keep this", conversation: "x".repeat(20_000), memory_context: "y".repeat(20_000) });
    const result = boundReasonerRequestContext("system", payload, [], 8_000, 1_000);
    const parsed = JSON.parse(result.user);
    expect(parsed.goal).toBe("keep this");
    expect(result.trimmedFields.length).toBeGreaterThan(0);
    expect(result.inputChars).toBeLessThanOrEqual(Math.floor((8_000 - 1_000 - 1_000) * 3.2));
  });

  it("fails closed when fixed instructions and schemas alone exceed the window", () => {
    expect(() => boundReasonerRequestContext("system".repeat(10_000), JSON.stringify({ goal: "g" }), [], 2_048, 1_500))
      .toThrow("reasoner_fixed_prompt_exceeds_context_budget");
  });

  it("includes opaque provider reasoning metadata in the preflight budget", () => {
    const context = boundReasonerRequestContext("system", JSON.stringify({ goal: "continue" }), [], 2_048, 1_500, 500);
    expect(context.inputChars).toBe("system".length + context.user.length + 2 + 500);
    expect(() => boundReasonerRequestContext("system", JSON.stringify({ goal: "continue" }), [], 2_048, 1_500, 7_000))
      .toThrow("provider_context_chars=7000");
  });

  it("terminates while trimming an oversized two-item operations catalog", () => {
    const payload = JSON.stringify({
      goal: "keep this",
      available_operations: [
        { script: "first", description: "a".repeat(8_000) },
        { script: "second", description: "b".repeat(8_000) },
      ],
    });

    const result = boundReasonerRequestContext("system", payload, [], 2_048, 1_500);
    expect(result.trimmedFields).toContain("available_operations");
    expect(JSON.parse(result.user).available_operations).toEqual([]);
  });

  it("applies the per-call ceiling even when the model window is enormous", () => {
    const payload = JSON.stringify({ goal: "keep this", memory_context: "m".repeat(180_000), conversation: "c".repeat(180_000) });
    const result = boundReasonerRequestContext("system", payload, [], 1_000_000, 1_500);
    expect(result.inputChars).toBeLessThanOrEqual(MAX_REASONER_INPUT_TOKENS * 3.2);
    expect(result.trimmedFields).toContain("memory_context");
    expect(result.trimmedFields).toContain("conversation");
  });

  it("trims a five-megabyte adversarial observation without losing the goal", () => {
    const payload = JSON.stringify({ goal: "summarize safely", observation: { hostile: "x".repeat(5 * 1024 * 1024) } });
    const result = boundReasonerRequestContext("system", payload, [], 1_000_000, 1_500);
    expect(JSON.parse(result.user)).toMatchObject({ goal: "summarize safely" });
    expect(JSON.parse(result.user)).not.toHaveProperty("observation");
    expect(result.inputChars).toBeLessThanOrEqual(MAX_REASONER_INPUT_TOKENS * 3.2);
  });
});
