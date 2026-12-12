// D03.M1.3 owner authority for bot (project) edits.
//
// The bot's owner (projects.owner_user_id) may change any field and may archive/delete the bot
// regardless of Space role. A Space admin who is not the owner may change only the policy-limit
// fields listed in BOT_OVERSIGHT_FIELDS. Every other member, and anyone who has left the Space, is
// refused. This module is pure so the policy can be tested without the worker or Durable Object.

/** Fields a non-owner Space admin may change. Ruling: the spec names "policy-limited settings"
 *  without listing them; these are the caps the bot's spend and traffic are bounded by. Cost if
 *  wrong: an admin who needs another field must ask the owner, which is the conservative side. */
export const BOT_OVERSIGHT_FIELDS: ReadonlySet<string> = new Set([
  "status",
  "max_threads",
  "execution_ceiling",
  "daily_spend_cap_credits",
  "external_daily_message_cap",
]);

export type BotAuthorityDecision = { allowed: true } | { allowed: false; error_code: "bot_owner_required" };

export function isBotOwner(ownerUserId: string | null | undefined, userId: string): boolean {
  return typeof ownerUserId === "string" && ownerUserId.length > 0 && ownerUserId === userId;
}

export function decideBotUpdate(input: {
  /** The caller's current Space role, or null when they are not a member. */
  callerRole: string | null;
  isOwner: boolean;
  /** Top-level keys of the PATCH body. */
  fields: readonly string[];
}): BotAuthorityDecision {
  if (input.callerRole === null) return { allowed: false, error_code: "bot_owner_required" };
  if (input.isOwner) return { allowed: true };
  const isAdmin = input.callerRole === "owner" || input.callerRole === "admin";
  if (isAdmin && input.fields.every(field => BOT_OVERSIGHT_FIELDS.has(field))) return { allowed: true };
  return { allowed: false, error_code: "bot_owner_required" };
}
