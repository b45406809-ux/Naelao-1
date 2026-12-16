import { describe, expect, it } from "vitest";
import { CHAT_KINDS, botShouldAnswer, chatKind, mentionNamesFor, mentionsBot, projectRoleLabel, tierForChatKind } from "./chat-kinds";

describe("chat kinds", () => {
  it("maps the four stored tiers to owner, group, and customer chats", () => {
    expect(chatKind({ thread_tier: "tier_4_scratchpad" })).toBe("owner");
    expect(chatKind({ thread_tier: "tier_1_team" })).toBe("group");
    expect(chatKind({ thread_tier: "tier_2_task" })).toBe("group");
    expect(chatKind({ thread_tier: "tier_3_consult" })).toBe("customer");
    expect(chatKind({ thread_tier: "tier_3_consult", system_internal: true })).toBeNull();
    expect(chatKind({ thread_tier: "tier_3_consult", system_internal: 1 })).toBeNull();
    expect(chatKind({ thread_tier: undefined })).toBe("group");
  });
  it("maps new chat kinds back to the compatible stored thread tiers", () => {
    expect(tierForChatKind("owner")).toBe("tier_4_scratchpad");
    expect(tierForChatKind("group")).toBe("tier_1_team");
    expect(tierForChatKind("customer")).toBe("tier_3_consult");
    expect(CHAT_KINDS.map((k) => k.label)).toEqual(["Owner chats", "Group chats", "Customer chats"]);
  });
});

describe("stored chat_kind", () => {
  it("reads the stored chat_kind before the legacy tier", () => {
    expect(chatKind({ chat_kind: "customer", thread_tier: "tier_1_team" })).toBe("customer");
    expect(chatKind({ chat_kind: "owner", thread_tier: "tier_2_task" })).toBe("owner");
    expect(chatKind({ chat_kind: "group", thread_tier: "tier_3_consult" })).toBe("group");
  });
  it("falls back to the tier when no chat_kind is stored", () => {
    expect(chatKind({ thread_tier: "tier_3_consult" })).toBe("customer");
    expect(chatKind({ chat_kind: null, thread_tier: "tier_4_scratchpad" })).toBe("owner");
  });
  it("keeps system threads out of every chat kind even when chat_kind is stored", () => {
    expect(chatKind({ chat_kind: "owner", thread_tier: "tier_4_scratchpad", system_internal: true })).toBeNull();
  });
});

describe("group chat mentions", () => {
  const names = mentionNamesFor({ name: "Launch" }, "Ada");
  const mine = { role: "user", author_type: "user", author_id: "u1" };
  const theirs = { role: "user", author_type: "user", author_id: "u2" };
  it("always answers in owner and customer chats", () => {
    expect(botShouldAnswer({ kind: "owner", text: "hi", mentionNames: names, senderId: "u1", history: [theirs] })).toBe(true);
    expect(botShouldAnswer({ kind: "customer", text: "hi", mentionNames: names, senderId: "u1", history: [theirs] })).toBe(true);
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
