// Two kinds of chat with a project bot, the way Grok Bot's Team Bots work:
// - a private chat: one person and the bot; nobody else (not even the project owner) can read it.
// - a group chat: shared with the project's members; the bot answers when someone @mentions it.
// The SpaceDO stores this as thread_tier: tier_4_scratchpad = private, anything else = group
// (tier_1_team / tier_2_task, plus worker consultations, which are shown with the group chats).
import type { ThreadSummary } from "./api";

export type ChatKind = "private" | "group";

export const CHAT_KINDS: ReadonlyArray<{ id: ChatKind; label: string; description: string; tier: "tier_4_scratchpad" | "tier_1_team" }> = [
  { id: "private", label: "Chats", description: "Only you and the bot", tier: "tier_4_scratchpad" },
  { id: "group", label: "Group chats", description: "Shared with project members · @mention the bot", tier: "tier_1_team" },
];

export function chatKind(thread: Pick<ThreadSummary, "thread_tier">): ChatKind {
  return thread.thread_tier === "tier_4_scratchpad" ? "private" : "group";
}

export function tierForChatKind(kind: ChatKind): "tier_4_scratchpad" | "tier_1_team" {
  return kind === "private" ? "tier_4_scratchpad" : "tier_1_team";
}
