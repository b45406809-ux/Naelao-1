// Product chat kinds are owner, group, and customer. Existing thread tiers remain the persisted
// compatibility format until the additive group/chat data model is fully adopted.
import type { ThreadSummary } from "./api";

export type ChatKind = "owner" | "group" | "customer";

export const CHAT_KINDS: ReadonlyArray<{ id: ChatKind; label: string; description: string; tiers: readonly NonNullable<ThreadSummary["thread_tier"]>[] }> = [
  { id: "owner", label: "Owner chats", description: "Private chats with your bot", tiers: ["tier_4_scratchpad"] },
  { id: "group", label: "Group chats", description: "Shared bot conversations · @mention a bot to get its reply", tiers: ["tier_1_team", "tier_2_task"] },
  { id: "customer", label: "Customer chats", description: "Private conversations with outside customers", tiers: ["tier_3_consult"] },
];

/** The stored `chat_kind` (D04.M1.1) wins when the server sends one; the legacy tier maps only when it is absent. */
export function chatKind(thread: {
  chat_kind?: ChatKind | null | undefined;
  thread_tier?: ThreadSummary["thread_tier"] | undefined;
  system_internal?: number | boolean;
}): ChatKind | null {
  if (thread.system_internal === true || thread.system_internal === 1) return null;
  if (thread.chat_kind === "owner" || thread.chat_kind === "group" || thread.chat_kind === "customer") return thread.chat_kind;
  switch (thread.thread_tier) {
    case "tier_4_scratchpad": return "owner";
    case "tier_3_consult": return "customer";
    case "tier_1_team":
    case "tier_2_task":
    default: return "group";
  }
}

export function tierForChatKind(kind: ChatKind): NonNullable<ThreadSummary["thread_tier"]> {
  switch (kind) {
    case "owner": return "tier_4_scratchpad";
    case "customer": return "tier_3_consult";
    case "group": return "tier_1_team";
  }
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
 * Whether the bot runs for this message. Owner and customer chats always run. In a group chat the bot only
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
  if (input.kind === "owner" || input.kind === "customer") return true;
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
