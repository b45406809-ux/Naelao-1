import { describe, expect, it } from "vitest";
import { CHAT_KINDS, chatKind, tierForChatKind } from "./chat-kinds";

describe("chat kinds", () => {
  it("treats only tier_4 threads as private chats", () => {
    expect(chatKind({ thread_tier: "tier_4_scratchpad" })).toBe("private");
    for (const tier of ["tier_1_team", "tier_2_task", "tier_3_consult", undefined] as const) {
      expect(chatKind({ thread_tier: tier })).toBe("group");
    }
  });
  it("creates private chats as tier_4 and group chats as tier_1", () => {
    expect(tierForChatKind("private")).toBe("tier_4_scratchpad");
    expect(tierForChatKind("group")).toBe("tier_1_team");
    expect(CHAT_KINDS.map((k) => k.label)).toEqual(["Chats", "Group chats"]);
  });
});
