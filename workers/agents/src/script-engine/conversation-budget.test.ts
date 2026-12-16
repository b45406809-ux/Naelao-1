import { describe, expect, it } from "vitest";
import { buildConversationContext, conversationLimitsForWindow, DEFAULT_CONVERSATION_LIMITS } from "./conversation-context.js";

// D05.M4.1 / D05.8.14: the recent window scales with the model window (15 percent, clamped to
// 3,000..24,000 tokens), and truncation never splits a surrogate pair.
describe("window-proportional conversation budget", () => {
  it.each([
    [24_000, 3_600],
    [10_000, 3_000],
    [32_000, 4_800],
    [128_000, 19_200],
    [190_000, 24_000],
    [1_000_000, 24_000],
    [undefined, DEFAULT_CONVERSATION_LIMITS.maxTokens],
  ])("window %s gets a %s token budget", (window, budget) => {
    expect(conversationLimitsForWindow(window).maxTokens).toBe(budget);
  });

  it("keeps the newest message when a single message exceeds the whole budget", () => {
    const huge = "x".repeat(200_000);
    const ctx = buildConversationContext([
      { role: "user", content: huge, created_at: "2026-01-01T00:00:00.000Z" },
      { role: "user", content: "what did I ask last?", created_at: "2026-01-01T00:00:01.000Z" },
    ], "", conversationLimitsForWindow(24_000));
    expect(ctx.recent.at(-1)?.content).toBe("what did I ask last?");
  });

  it("never leaves a lone high surrogate at the truncation point", () => {
    const content = "a".repeat(1999) + "😀" + "tail";
    const ctx = buildConversationContext([{ role: "user", content, created_at: "2026-01-01T00:00:00.000Z" }], "", DEFAULT_CONVERSATION_LIMITS);
    const text = ctx.recent[0]!.content;
    expect(text).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
    expect(text).toContain("[truncated");
  });
});
