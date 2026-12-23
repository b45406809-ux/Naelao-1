/**
 * Turning a channel off removes the chat accounts paired with it, so turning it on again never lets an old phone
 * back in. A channel that had paired accounts goes back to "not connected"; one that runs an installed handler
 * keeps its binding, switched off. A Space's own provider app has no pairings and is only switched off.
 */
export function disconnectChannelStatements(db: D1Database, tenantId: string, spaceId: string, channel: string): D1PreparedStatement[] {
  return [
    db.prepare("UPDATE channel_links SET enabled = 0 WHERE tenant_id = ? AND space_id = ? AND channel = ?").bind(tenantId, spaceId, channel),
    // Before the pairings go: this row only counts as paired while they exist.
    db.prepare(`DELETE FROM channel_links WHERE tenant_id = ? AND space_id = ? AND channel = ? AND extension_instance_id IS NULL
      AND EXISTS (SELECT 1 FROM channel_pairings p WHERE p.tenant_id = channel_links.tenant_id
        AND p.space_id = channel_links.space_id AND p.channel = channel_links.channel AND instr(p.external_id, ':') = 0)`).bind(tenantId, spaceId, channel),
    // A bot's own Telegram ('<bot>:<chat>') is disconnected on that bot's page, not here.
    db.prepare("DELETE FROM channel_pairings WHERE tenant_id = ? AND space_id = ? AND channel = ? AND instr(external_id, ':') = 0").bind(tenantId, spaceId, channel),
  ];
}
