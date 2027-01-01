// D21.7 / 11.G5: whether a Space's admins want status incidents in Activity. The caller has already checked
// that this is a Space admin. The router sends the notices (workers/router/src/incident-notices.ts).
export async function readIncidentAlerts(db: D1Database, tenantId: string, spaceId: string): Promise<boolean> {
  return !!await db.prepare("SELECT 1 AS subscribed FROM space_incident_subscriptions WHERE tenant_id = ? AND space_id = ?").bind(tenantId, spaceId).first();
}

export async function writeIncidentAlerts(db: D1Database, tenantId: string, spaceId: string, subscribed: boolean): Promise<void> {
  await db.prepare(subscribed ? "INSERT OR IGNORE INTO space_incident_subscriptions (tenant_id, space_id) VALUES (?, ?)"
    : "DELETE FROM space_incident_subscriptions WHERE tenant_id = ? AND space_id = ?").bind(tenantId, spaceId).run();
}
