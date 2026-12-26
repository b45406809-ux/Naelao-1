// D05.M1.2.a-d and D05.8.6: visibility of a project fact (bot memory) per chat kind and viewer.
//
// A fact's visibility is one of:
//   - `bot`: the bot's memory, recallable in every chat kind that the chat's own rules allow (D04.M1.3).
//   - `owner_only`: learned in, or marked private from, the bot owner's own owner chat.
//   - `contact:<id>`: learned in a customer chat with one channel contact; recalled only there.
// Recall filters by visibility and chat kind, never by the writer's role rank (D05.M1.2.d).
//
// Ruling (D05 lane): a viewer in a customer chat sees `bot` facts as well, because the owner's teaching
// (D05.M1.2.a) must reach customers. Guests and contacts never see `owner_only` or another contact's
// facts. Cost if wrong: a customer can see owner memory marked `bot`; the owner can mark a fact
// `owner_only` to prevent that.

export type MemoryChatKind = "owner" | "group" | "customer";
export type MemoryVisibility = "bot" | "owner_only" | `contact:${string}`;
export type MemoryViewer =
  | { kind: "owner" }
  | { kind: "member" }
  | { kind: "contact"; contactId: string };

export function contactVisibility(contactId: string): MemoryVisibility {
  return `contact:${contactId}`;
}

export function isMemoryVisibility(value: string): value is MemoryVisibility {
  return value === "bot" || value === "owner_only" || (value.startsWith("contact:") && value.length > "contact:".length);
}

/** Whether a fact with this visibility may be recalled into a chat of this kind for this viewer. */
export function factVisibleInChat(chat: MemoryChatKind, visibility: MemoryVisibility, viewer: MemoryViewer): boolean {
  if (visibility === "bot") return true;
  if (visibility === "owner_only") return chat === "owner" && viewer.kind === "owner";
  const contactId = visibility.slice("contact:".length);
  return chat === "customer" && viewer.kind === "contact" && viewer.contactId === contactId;
}

/** The visibility values a recall in this chat may match. Used to build the SQL filter, so the SQL
 * and the truth table above cannot drift apart. `null` chat kind (no thread) gets bot memory only. */
export function recallableVisibilities(chat: MemoryChatKind | null, viewer: MemoryViewer): MemoryVisibility[] {
  const out: MemoryVisibility[] = ["bot"];
  if (chat === "owner" && viewer.kind === "owner") out.push("owner_only");
  if (chat === "customer" && viewer.kind === "contact" && viewer.contactId) out.push(contactVisibility(viewer.contactId));
  return out;
}

export type MemoryWriteDecision =
  | { action: "write"; visibility: MemoryVisibility }
  | { action: "suggest" };

export interface MemoryWriteInput {
  chatKind: MemoryChatKind | null;
  /** The speaker is the bot owner of the chat's bot (owner chat, or host owner of a group). */
  speakerIsBotOwner: boolean;
  /** The speaker may manage project memory (project owner/editor or Space owner/admin). */
  speakerCanManage: boolean;
  /** The owner asked for this fact to stay in their own owner chat. */
  markedPrivate: boolean;
  /** The channel contact of a customer chat. */
  contactId: string | null;
  /** No speaker identity at all (system or workflow write): team memory, as before. */
  hasSpeaker: boolean;
}

/** Where a learned fact goes (D05.M1.2.a-c). Customer statements never become bot memory; guest
 * statements become suggestions for the owner; owner statements become bot memory unless private. */
export function memoryWriteDecision(input: MemoryWriteInput): MemoryWriteDecision {
  // A customer chat comes first: a channel run has no signed-in speaker, and its words are still a customer's.
  if (input.chatKind === "customer") {
    return input.contactId ? { action: "write", visibility: contactVisibility(input.contactId) } : { action: "suggest" };
  }
  if (!input.hasSpeaker) return { action: "write", visibility: "bot" };
  if (input.chatKind === "owner") {
    if (!input.speakerIsBotOwner) return { action: "suggest" };
    return { action: "write", visibility: input.markedPrivate ? "owner_only" : "bot" };
  }
  // Group, or a chat whose kind is unknown: only a manager's statement is team memory.
  return input.speakerCanManage ? { action: "write", visibility: "bot" } : { action: "suggest" };
}
