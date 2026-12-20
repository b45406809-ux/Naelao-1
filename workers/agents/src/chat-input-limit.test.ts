import { describe, expect, it } from "vitest";
import { MAX_CHAT_INPUT_BYTES, chatInputBytes, chatInputTooLarge } from "./chat-input-limit.js";
import { boundReasonerRequestContext, MAX_REASONER_INPUT_TOKENS } from "./script-engine/request-context-budget.js";

describe("chat input limit", () => {
  it("matches the Spaces message store cap of 128 KiB", () => {
    expect(MAX_CHAT_INPUT_BYTES).toBe(131_072);
  });

  it("accepts a message that the old 10,000-character limit refused", () => {
    expect(chatInputTooLarge("a".repeat(10_001))).toBe(false);
    expect(chatInputTooLarge("a".repeat(100_000))).toBe(false);
  });

  it("accepts exactly the cap and refuses one byte more", () => {
    expect(chatInputTooLarge("a".repeat(MAX_CHAT_INPUT_BYTES))).toBe(false);
    expect(chatInputTooLarge("a".repeat(MAX_CHAT_INPUT_BYTES + 1))).toBe(true);
  });

  it("counts UTF-8 bytes, not characters, for CJK, Arabic and emoji", () => {
    const cjk = "\u4e2d".repeat(43_691); // 3 bytes each = 131,073 bytes
    expect(cjk.length).toBeLessThan(MAX_CHAT_INPUT_BYTES);
    expect(chatInputBytes(cjk)).toBe(131_073);
    expect(chatInputTooLarge(cjk)).toBe(true);
    expect(chatInputTooLarge("\u{1F600}".repeat(32_768))).toBe(false); // 4 bytes each = exactly the cap
    expect(chatInputTooLarge("\u{1F600}".repeat(32_769))).toBe(true);
    expect(chatInputTooLarge("\u0645".repeat(65_537))).toBe(true); // 2 bytes each
  });
});

describe("reasoner request budget with a long user message", () => {
  const window = 1_048_576;

  it("keeps a maximum-size goal whole instead of failing the run", () => {
    const goal = "a".repeat(MAX_CHAT_INPUT_BYTES - 200);
    const user = JSON.stringify({ goal, conversation: "c".repeat(400_000), observation: "o".repeat(400_000) });
    const result = boundReasonerRequestContext("system", user, [], window, 1_500, 0, MAX_REASONER_INPUT_TOKENS, goal.length);
    expect((JSON.parse(result.user) as { goal: string }).goal).toBe(goal);
    // The platform's own context stays inside its 32k-token ceiling; only the person's message is on top.
    expect(result.inputChars).toBeLessThanOrEqual(Math.floor(MAX_REASONER_INPUT_TOKENS * 3.2) + goal.length);
    expect(result.trimmedFields).toEqual(expect.arrayContaining(["conversation", "observation"]));
  });

  it("does not make the platform's own context shrink to make room for the person's message", () => {
    const goal = "a".repeat(MAX_CHAT_INPUT_BYTES - 200);
    const user = JSON.stringify({ goal, conversation: "c".repeat(400_000) });
    const conversationKept = (allowance: number) => (JSON.parse(boundReasonerRequestContext(
      "system", user, [], window, 1_500, 0, MAX_REASONER_INPUT_TOKENS, allowance).user) as { conversation: string }).conversation.length;
    // Without the allowance the long goal eats into history; with it, history keeps its full share.
    expect(conversationKept(goal.length) - conversationKept(0)).toBeGreaterThan(goal.length - 1_000);
  });

  it("clamps the allowance so an inflated goal size cannot lift the ceiling further", () => {
    const user = JSON.stringify({ goal: "g", observation: "o".repeat(2_000_000) });
    const result = boundReasonerRequestContext("system", user, [], window, 1_500, 0, MAX_REASONER_INPUT_TOKENS, 10_000_000);
    expect(result.inputChars).toBeLessThanOrEqual(Math.floor(MAX_REASONER_INPUT_TOKENS * 3.2) + MAX_CHAT_INPUT_BYTES);
  });

  it("still respects a small model window", () => {
    const goal = "a".repeat(50_000);
    expect(() => boundReasonerRequestContext("system", JSON.stringify({ goal }), [], 8_000, 1_000, 0, MAX_REASONER_INPUT_TOKENS, goal.length))
      .toThrow("reasoner_fixed_prompt_exceeds_context_budget");
  });
});

describe("script run route input limit", () => {
  async function post(goal: string) {
    const { app } = await import("./index.js");
    const { mintInternalToken } = await import("@naelao/http");
    const secret = "chat-input-limit-secret";
    return app.request("/agents/agent-1/script/run", {
      method: "POST",
      headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant-a",
        "x-naelao-internal-token": await mintInternalToken(secret, "tenant-a") },
      // No spaceId: a goal that passes the size check stops at the next validation instead.
      body: JSON.stringify({ goal }),
    }, { PLATFORM_SECRET: secret } as never);
  }

  // Importing the whole Agents Worker is slow on a cold module graph.
  it("lets a 50,000-character message past the input check", { timeout: 60_000 }, async () => {
    const response = await post("a".repeat(50_000));
    expect(response.status).toBe(400);
    expect(await response.text()).toContain("spaceId is required");
  });

  it("refuses a message over 128 KiB with the new limit", { timeout: 60_000 }, async () => {
    const response = await post("a".repeat(MAX_CHAT_INPUT_BYTES + 1));
    expect(response.status).toBe(400);
    expect(await response.text()).toContain("131,072 bytes");
  });
});
