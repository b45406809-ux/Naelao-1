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

export function chatKind(thread: { thread_tier?: ThreadSummary["thread_tier"] | undefined }): ChatKind {
  return thread.thread_tier === "tier_4_scratchpad" ? "private" : "group";
}

export function tierForChatKind(kind: ChatKind): "tier_4_scratchpad" | "tier_1_team" {
  return kind === "private" ? "tier_4_scratchpad" : "tier_1_team";
}

/** Names that call the bot in a group chat: `@<project>`, `@<project> bot`, `@<bot name>` or `@bot`. */
export function mentionNamesFor(project: { name: string }, botName?: string | null): string[] {
  const names = new Set<string>(["bot", project.name, `${project.name} bot`]);
  if (botName) names.add(botName);
  return [...names].map((name) => name.trim().toLowerCase()).filter(Boolean);
}

export function mentionsBot(text: string, names: readonly string[]): boolean {
  const lower = text.toLowerCase();
  return names.some((name) => {
    const at = lower.indexOf(`@${name}`);
    if (at < 0) return false;
    const next = lower.charAt(at + name.length + 1);
    return next === "" || !/[a-z0-9_-]/.test(next);
  });
}

/**
 * Whether the bot runs for this message. Private chats always run. In a group chat the bot only
 * answers when @mentioned, like a Team Bot in a channel, except while the sender is the only
 * person who has written there (a group chat you have to yourself behaves like a 1:1 chat).
 */
export function botShouldAnswer(input: {
  kind: ChatKind;
  text: string;
  mentionNames: readonly string[];
  senderId: string;
  history: ReadonlyArray<{ role: string; author_type?: string | null; author_id?: string | null }>;
}): boolean {
  if (input.kind === "private") return true;
  if (mentionsBot(input.text, input.mentionNames)) return true;
  const otherPeople = input.history.some((message) =>
    message.role === "user" && message.author_type !== "agent" && Boolean(message.author_id) && message.author_id !== input.senderId);
  return !otherPeople;
}

/** Bot roles as people see them: project owner → Owner, editor → Manager (settings, sharing,
 *  reviewing learnings), viewer → Collaborator (chats and teaches; team learnings go to review).
 *  Any other role (space roles in mixed rosters) is shown as stored. */
export function projectRoleLabel(role: string | null | undefined): string {
  switch (role) {
    case "owner": return "Owner";
    case "editor": return "Manager";
    case "viewer": return "Collaborator";
    default: return role ?? "";
  }
}
