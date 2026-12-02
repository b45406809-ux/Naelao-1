import { describe, expect, it } from "vitest";
import { CHAT_KINDS, botShouldAnswer, chatKind, mentionNamesFor, mentionsBot, projectRoleLabel, tierForChatKind } from "./chat-kinds";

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

describe("group chat mentions", () => {
  const names = mentionNamesFor({ name: "Launch" }, "Ada");
  const mine = { role: "user", author_type: "user", author_id: "u1" };
  const theirs = { role: "user", author_type: "user", author_id: "u2" };
  it("always answers in a private chat", () => {
    expect(botShouldAnswer({ kind: "private", text: "hi", mentionNames: names, senderId: "u1", history: [theirs] })).toBe(true);
  });
  it("answers a lone person in a group chat without a mention", () => {
    expect(botShouldAnswer({ kind: "group", text: "hi", mentionNames: names, senderId: "u1", history: [mine] })).toBe(true);
  });
  it("waits for a mention once someone else has written", () => {
    expect(botShouldAnswer({ kind: "group", text: "hi all", mentionNames: names, senderId: "u1", history: [mine, theirs] })).toBe(false);
    expect(botShouldAnswer({ kind: "group", text: "@ada can you check", mentionNames: names, senderId: "u1", history: [theirs] })).toBe(true);
    expect(botShouldAnswer({ kind: "group", text: "@Launch Bot status?", mentionNames: names, senderId: "u1", history: [theirs] })).toBe(true);
    expect(botShouldAnswer({ kind: "group", text: "hey @bot", mentionNames: names, senderId: "u1", history: [theirs] })).toBe(true);
  });
  it("does not match a longer handle", () => {
    expect(mentionsBot("@botany notes", names)).toBe(false);
    expect(mentionsBot("ask @bot.", names)).toBe(true);
  });
});

describe("role labels", () => {
  it("shows project roles as Owner, Manager and Collaborator", () => {
    expect(["owner", "editor", "viewer", "admin"].map(projectRoleLabel)).toEqual(["Owner", "Manager", "Collaborator", "admin"]);
  });
});
