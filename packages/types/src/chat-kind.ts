// D04.M1.1 chat kinds. Decision 3: a chat is an owner chat (one person and their bot, private), a
// group (hosted by one bot, other bots join with their owners) or a customer chat (one outside
// person and the bot). Internal threads (consults, sub-agents, system threads) are not chat kinds.

export const CHAT_KINDS = ["owner", "group", "customer"] as const;
export type ChatKind = (typeof CHAT_KINDS)[number];

export function isChatKind(value: unknown): value is ChatKind {
  return typeof value === "string" && (CHAT_KINDS as readonly string[]).includes(value);
}

/** The legacy thread shape used by migration 190 (threads.chat_kind). */
export interface LegacyThreadShape {
  threadKind: string;
  threadTier: string;
  createdBy: string | null;
  systemInternal: boolean;
  groupProjectIds: readonly string[] | null;
  /** Distinct human (non-bot) authors of the thread's user messages. */
  humanAuthors: readonly string[];
}

/**
 * Maps a legacy thread to its chat kind, mirroring the CASE order of migration 190. Returns null
 * for internal threads. The order matters: a channel is a customer chat even when system_internal.
 */
export function chatKindForLegacyThread(shape: LegacyThreadShape): ChatKind | null {
  if (shape.threadKind === "channel") return "customer";
  if (shape.systemInternal || shape.threadTier === "tier_3_consult" || shape.threadKind === "sub_agent") return null;
  if (shape.threadTier === "tier_4_scratchpad") return "owner";
  if (shape.threadTier === "tier_1_team") return "group";
  if (shape.groupProjectIds !== null) return "group";
  if (shape.threadTier === "tier_2_task" && shape.threadKind === "primary" && shape.createdBy !== null) {
    const otherHumans = shape.humanAuthors.filter((author) => author !== shape.createdBy);
    return otherHumans.length === 0 ? "owner" : "group";
  }
  return "group";
}
