// D18.M1.2: what a person may read in a notice about a bot another member made. A notice for the bot's
// owner alone is left out; anything else keeps only its metadata (which bot, what kind of thing), never
// the words from the owner's chat or the action's details. The kinds match the notification catalogue
// (workers/notifications/src/catalogue.ts); a test holds them together.

export const OWNER_ONLY_KINDS: ReadonlySet<string> = new Set(["run_failed", "channel_extension_session_save_failed"]);

const SUMMARY: Record<string, (bot: string) => string> = {
  approval_requested: (bot) => `${bot} has a pending approval`,
  inbound_message_blocked: (bot) => `An inbound message to ${bot} was blocked`,
  channel_extension_required: (bot) => `A conversation with ${bot} is waiting for a handler`,
  channel_extension_review_required: (bot) => `A conversation with ${bot} needs review`,
};

/** The end users who belong to the Space, suspended ones included: their bots are still theirs. */
export async function memberIds(db: D1Database, spaceId: string, tenantId: string): Promise<Set<string>> {
  const rows = await db.prepare("SELECT end_user_id FROM space_members WHERE space_id = ? AND tenant_id = ?")
    .bind(spaceId, tenantId).all<{ end_user_id: string }>();
  return new Set((rows.results ?? []).map((row) => row.end_user_id));
}

export interface ViewerNoticeRow {
  kind?: unknown;
  title?: unknown;
  body?: unknown;
  recipient_user_id?: unknown;
  bot_name?: unknown;
  bot_creator?: unknown;
}

/** `memberIds`: the Space's current members. A bot made by anyone else (provisioning, a builder) is the Space's own. */
export function noticesForViewer<T extends ViewerNoticeRow>(rows: T[], viewerUserId: string, memberIds: ReadonlySet<string>): Array<Omit<T, "bot_name" | "bot_creator">> {
  return rows.flatMap((row) => {
    const { bot_name: botName, bot_creator: creator, ...notice } = row;
    const anothersBot = typeof creator === "string" && creator !== viewerUserId && memberIds.has(creator);
    if (!anothersBot || notice.recipient_user_id === viewerUserId) return [notice];
    const kind = typeof notice.kind === "string" ? notice.kind : "";
    if (OWNER_ONLY_KINDS.has(kind)) return [];
    const bot = typeof botName === "string" && botName ? botName : "A member's bot";
    return [{ ...notice, title: SUMMARY[kind]?.(bot) ?? `${bot} has a notice for its owner`, body: "" }];
  });
}
