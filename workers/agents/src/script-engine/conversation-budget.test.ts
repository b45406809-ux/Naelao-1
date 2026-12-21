import { describe, expect, it } from "vitest";
import { buildConversationContext, conversationLimitsForWindow, DEFAULT_CONVERSATION_LIMITS, jsonEscapedBytes, planConversationCompaction } from "./conversation-context.js";

// D05.M4.1 / D05.8.14: the recent window scales with the model window (15 percent, clamped to
// 3,000..16,400 tokens; D06.4 per-call bound 20k, ruling 2026-12-20), and truncation never splits a surrogate pair.
describe("window-proportional conversation budget", () => {
  it.each([
    [24_000, 3_600],
    [10_000, 3_000],
    [32_000, 4_800],
    // D06.4: per-call input ≤ 20k tokens; the 16,400 ceiling (ruling 2026-12-20) also applies here,
    // because the proportional 19,200 budget renders above 20k for long messages.
    [128_000, 16_400],
    [190_000, 16_400],
    [1_000_000, 16_400],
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

describe("auto compaction plan", () => {
  const limits = conversationLimitsForWindow(1_048_576);
  const message = (index: number, content = `message ${index}`) => ({ id: `m${index}`, role: index % 2 ? "assistant" : "user", content });

  it("lets one message use up to half the recent window before truncating it", () => {
    // D06.4 per-call bound (20k tokens, ruling 2026-12-20) lowers the total to 16,400. The single-message
    // cap is still sized from the old 24,000 basis, so a long pasted brief keeps its length.
    expect(limits.maxTokens).toBe(16_400);
    expect(limits.maxMessageChars).toBe(46_200);
    expect(conversationLimitsForWindow(10_000).maxMessageChars).toBe(5_775);
    expect(DEFAULT_CONVERSATION_LIMITS.maxMessageChars).toBe(2_000);
  });

  it("is due at 25 user turns, not 24", () => {
    // Short user-only threads that fit the window, so only the turn count can trigger.
    const short = (turns: number) => Array.from({ length: turns }, (_, i) => ({ id: `u${i}`, role: "user", content: "hi" }));
    expect(planConversationCompaction(short(24), limits).due).toBe(false);
    expect(planConversationCompaction(short(25), limits).due).toBe(true);
  });

  it("measures the token ratio against the recent-window budget, not the provider window", () => {
    // About 0.8 of a 16,400-token budget (D06.4 ruling 2026-12-20) in two messages that each still fit.
    const big = "x".repeat(Math.ceil(0.8 * 16_400 * 3.85 / 2));
    const plan = planConversationCompaction([message(0, big), message(1, big)], limits);
    expect(plan.tokenUsageRatio).toBeGreaterThanOrEqual(0.8);
    expect(plan.due).toBe(true);
    expect(planConversationCompaction([message(0, "small")], limits).due).toBe(false);
  });

  it("selects exactly the messages the model can no longer see", () => {
    const thread = Array.from({ length: 45 }, (_, i) => message(i));
    const plan = planConversationCompaction(thread, limits);
    const context = buildConversationContext(thread, "", limits);
    expect(plan.toSummarize).toHaveLength(context.omittedMessages);
    expect(plan.toSummarize.at(-1)?.id).toBe("m14");
    expect(context.recent[0]?.content).toBe("message 15");
  });
});

// D06.8.17 case (a) follow-up (owner decision 2026-12-21): the reasoner payload is JSON, so quotes,
// backslashes and newlines are escaped (2 bytes each) and a message is sized by its JSON-escaped length.
describe("escape-aware conversation sizing", () => {
  it("counts a quote-heavy message at its JSON-escaped size", () => {
    // 3,000 quote characters are 3,000 bytes of text but 6,000 bytes inside the JSON payload.
    // With a 1,000-token budget the older 500-character prose message fits beside a 3,000-character
    // prose message (787 tokens) but not beside the same length of quotes (1,566 tokens).
    const limits = { ...DEFAULT_CONVERSATION_LIMITS, maxTokens: 1_000, maxMessageChars: 46_200 };
    const older = { id: "a", role: "user", content: "p".repeat(500) };
    const prose = { id: "b", role: "user", content: "p".repeat(3_000) };
    const quotes = { id: "b", role: "user", content: '"'.repeat(3_000) };
    expect(buildConversationContext([older, prose], "", limits).recent).toHaveLength(2);
    expect(buildConversationContext([older, quotes], "", limits).recent).toHaveLength(1);
  });

  it("truncates by escaped size, so the newest message cannot exceed the per-message cap", () => {
    // 100,000 quotes are 200,000 escaped bytes. The cap of 46,200 keeps 23,100 quotes and the marker.
    const ctx = buildConversationContext([{ id: "q", role: "user", content: '"'.repeat(100_000) }], "", conversationLimitsForWindow(1_000_000));
    const text = ctx.recent[0]!.content;
    expect(text.indexOf("…")).toBe(23_100);
    expect(text).toContain("[truncated");
  });

  it("sizes a message exactly as its JSON string literal", () => {
    // Consistency with the payload itself: the escaped size is the UTF-8 length of the JSON literal
    // minus its two quotes, for every escape class (quote, backslash, controls, CJK, emoji, lone surrogate).
    const samples = ['"', "\\", "\n\r\t\b\f", "\u0001\u001f", "季度", "😀x", "a\ud800b", "plain prose 123", "\u2028"];
    for (const sample of samples) {
      expect(jsonEscapedBytes(sample)).toBe(new TextEncoder().encode(JSON.stringify(sample)).length - 2);
    }
  });
});
