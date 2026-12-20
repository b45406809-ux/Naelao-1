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
    const payload = JSON.stringify({ goal: "keep this", memory_context: "m".repeat(400_000), conversation: "c".repeat(400_000) });
    const result = boundReasonerRequestContext("system", payload, [], 1_000_000, 1_500);
    expect(result.inputChars).toBeLessThanOrEqual(MAX_REASONER_INPUT_TOKENS * 3.2);
    expect(result.trimmedFields).toContain("memory_context");
    expect(result.trimmedFields).toContain("conversation");
  });

  // Spec D06.4: token estimates are byte-based, so Chinese (3 bytes/char), Arabic (2) and emoji (4)
  // cannot slip past the ceiling the way a UTF-16 character count let them.
  it("counts UTF-8 bytes: 120k Chinese characters of tool output are trimmed to the ceiling", () => {
    const utf8 = (text: string) => new TextEncoder().encode(text).length;
    const observation = "数据分析结果显示增长".repeat(12_000); // 120,000 chars, 360,000 bytes
    const payload = JSON.stringify({ goal: "用中文总结 — لخّص النتائج 📊", observation });
    const result = boundReasonerRequestContext("system", payload, [], 1_000_000, 1_500);
    expect(result.trimmedFields).toContain("observation");
    expect(utf8("system") + utf8(result.user)).toBeLessThanOrEqual(MAX_REASONER_INPUT_TOKENS * 3.2);
    expect(result.inputChars).toBe(utf8("system") + utf8(result.user) + utf8("[]"));
    expect(JSON.parse(result.user).goal).toBe("用中文总结 — لخّص النتائج 📊");
  });

  it("leaves an ASCII request's size unchanged (one byte per character)", () => {
    const payload = JSON.stringify({ goal: "keep this", observation: "plain ascii text" });
    const result = boundReasonerRequestContext("system", payload, [], 1_000_000, 1_500);
    expect(result.inputChars).toBe("system".length + payload.length + 2);
    expect(result.trimmedFields).toEqual([]);
  });

  it("trims a five-megabyte adversarial observation without losing the goal", () => {
    const payload = JSON.stringify({ goal: "summarize safely", observation: { hostile: "x".repeat(5 * 1024 * 1024) } });
    const result = boundReasonerRequestContext("system", payload, [], 1_000_000, 1_500);
    expect(JSON.parse(result.user)).toMatchObject({ goal: "summarize safely" });
    expect(JSON.parse(result.user)).not.toHaveProperty("observation");
    expect(result.inputChars).toBeLessThanOrEqual(MAX_REASONER_INPUT_TOKENS * 3.2);
  });
});

// D05.8.15: memory_context is small and high value, so it is the last optional field to be trimmed.
describe("reasoner context trim order", () => {
  it("trims observation and earlier steps before memory_context", () => {
    const user = JSON.stringify({
      goal: "find the launch budget",
      memory_context: "launch budget is 100 (owner-approved)",
      observation: "x".repeat(40_000),
      earlier_steps: "y".repeat(40_000),
    });
    const bounded = boundReasonerRequestContext("system", user, {}, 24_000, 1500, 0, 12_000);
    const parsed = JSON.parse(bounded.user) as Record<string, unknown>;
    expect(bounded.trimmedFields).toEqual(expect.arrayContaining(["observation"]));
    expect(bounded.trimmedFields).not.toContain("memory_context");
    expect(parsed["memory_context"]).toBe("launch budget is 100 (owner-approved)");
  });
});
