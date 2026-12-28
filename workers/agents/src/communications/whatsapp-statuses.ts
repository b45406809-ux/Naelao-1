/** D12.M5.2: Meta reports what happened to each sent message in `entry[].changes[].value.statuses[]`.
 *  A status only moves forward (sent, delivered, read), so a late or repeated callback changes nothing. */
const RANK: Record<string, number> = { sent: 1, delivered: 2, read: 3, failed: 4 };

export function whatsAppStatuses(payload: unknown): Array<{ id: string; status: string }> {
  const list = <T>(value: unknown): T[] => Array.isArray(value) ? value as T[] : [];
  return list<{ changes?: unknown }>((payload as { entry?: unknown } | null)?.entry)
    .flatMap(entry => list<{ value?: { statuses?: unknown } }>(entry?.changes))
    .flatMap(change => list<{ id?: unknown; status?: unknown }>(change?.value?.statuses))
    .flatMap(item => typeof item?.id === "string" && typeof item.status === "string" && item.status in RANK
      ? [{ id: item.id, status: item.status }] : [])
    .slice(0, 100);
}

/** Never fails the webhook: a status that cannot be saved is only logged. */
export async function recordWhatsAppStatuses(db: D1Database, tenantId: string, payload: unknown): Promise<void> {
  for (const { id, status } of whatsAppStatuses(payload)) {
    await db.prepare(`UPDATE notification_delivery_attempts SET delivery_status=?, delivery_status_at=datetime('now')
      WHERE tenant_id=? AND provider_receipt_id=? AND channel='whatsapp'
        AND CASE COALESCE(delivery_status,'') WHEN 'sent' THEN 1 WHEN 'delivered' THEN 2 WHEN 'read' THEN 3 WHEN 'failed' THEN 4 ELSE 0 END < ?`)
      .bind(status, tenantId, id, RANK[status]!).run()
      .catch((error: unknown) => console.warn("[channels] delivery status not saved:", error instanceof Error ? error.message : String(error)));
  }
}
