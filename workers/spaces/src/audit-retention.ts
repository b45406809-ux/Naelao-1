// P30.10: removes what bots did once it is older than the Space's plan keeps it. Money, security and erasure
// entries are not touched. Off unless AUDIT_RETENTION_ENABLED is "true": a removal cannot be undone.
import { AUDIT_LOG_DAYS, spaceRetentionPlan } from "@naelao/billing-core";
import { markAuditPruned, type AuditChainEnv } from "./audit-chain.js";

const KINDS = "('bot_action','approval','audit_log_exported')";
const SPACE = "CASE WHEN json_valid(event_data) THEN json_extract(event_data, '$.space_id') END";
const SHORTEST = Math.min(...Object.values(AUDIT_LOG_DAYS));
const stamp = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export async function pruneAuditLog(env: AuditChainEnv & { AUDIT_RETENTION_ENABLED?: string }, now: number): Promise<number> {
  if (env.AUDIT_RETENTION_ENABLED !== "true") return 0;
  const db = env.PLATFORM_DB;
  const { results } = await db.prepare(`SELECT DISTINCT tenant_id, ${SPACE} AS space_id FROM audit_log
    WHERE event_type IN ${KINDS} AND created_at < ? LIMIT 200`).bind(stamp(now - SHORTEST * 86_400_000)).all<{ tenant_id: string; space_id: string | null }>();
  let removed = 0;
  for (const { tenant_id: tenantId, space_id: spaceId } of results ?? []) {
    if (!spaceId) continue;
    const before = stamp(now - AUDIT_LOG_DAYS[await spaceRetentionPlan(db, tenantId, spaceId)] * 86_400_000);
    // The mark first: a day that is partly gone must not read as tampered with.
    await markAuditPruned(env, tenantId, spaceId, before);
    const [, deleted] = await db.batch([
      db.prepare("INSERT INTO audit_retention_gate (open) VALUES (1)"),
      db.prepare(`DELETE FROM audit_log WHERE tenant_id = ? AND event_type IN ${KINDS} AND ${SPACE} = ? AND created_at < ?`).bind(tenantId, spaceId, before),
      db.prepare("DELETE FROM audit_retention_gate"),
    ]);
    removed += deleted?.meta.changes ?? 0;
  }
  return removed;
}
