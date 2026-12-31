/**
 * Whose memory a run reads and writes. A bot's memory belongs to the bot's owner: anyone else who runs it, an
 * admin included, gets memory of their own under it. The Space bot's memory is the Space owner's.
 * A run with no person (a channel, a webhook) is the bot's own. Anything unsure keeps the person apart.
 */
export async function memoryScopeForPerson(db: D1Database | undefined, input: {
  spaceId: string; tenantId: string; scope: string; userId?: string | undefined;
  /** The person a bot other than the Space bot belongs to. */
  botOwner?: string | null | undefined; spaceBot: boolean;
}): Promise<string> {
  const { userId } = input;
  if (!userId) return input.scope;
  const apart = `${input.scope}~${userId}`;
  if (!input.spaceBot) return input.botOwner && input.botOwner !== userId ? apart : input.scope;
  if (!db) return input.scope;
  try {
    const member = await db.prepare("SELECT role FROM space_members WHERE space_id = ? AND tenant_id = ? AND end_user_id = ?")
      .bind(input.spaceId, input.tenantId, userId).first<{ role: string }>();
    // No membership row: a builder's own sign-in, not another member of this Space.
    return !member || member.role === "owner" ? input.scope : apart;
  } catch {
    return apart;
  }
}
