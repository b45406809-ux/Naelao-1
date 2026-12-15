// SpaceDO side of the scheduled chat-history retention sweep (see ../chat-retention.ts).
//
// Follows the explicit data-ops retention path: only `messages` rows are deleted, sessions stay,
// sessions with a retention hold are skipped, an erased Space is refused, and every batch writes a
// `space_retention_events` row. When the Space's data-ops policy requires an archive before
// deletion, the automatic sweep deletes nothing: that policy needs the reviewed preview/apply flow.

interface SqlLike {
  exec<T = Record<string, unknown>>(query: string, ...params: unknown[]): { toArray(): T[] };
}

interface StorageLike {
  sql: SqlLike;
  transactionSync<T>(closure: () => T): T;
}

export type ChatRetentionSweepOutcome =
  | { status: "swept"; deleted: number; more: boolean; cutoff: string }
  | { status: "skipped"; reason: "space_erased" | "archive_before_delete"; deleted: 0; more: false };

const MAX_BATCH = 1000;

function tableExists(sql: SqlLike, name: string): boolean {
  return sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name=?", name).toArray()[0]?.n === 1;
}

export function sweepExpiredChatMessages(storage: StorageLike, input: {
  tenantId: string;
  spaceId: string;
  retentionDays: number;
  limit: number;
  now?: Date;
}): ChatRetentionSweepOutcome {
  const sql = storage.sql;
  const now = input.now ?? new Date();
  if (tableExists(sql, "space_erasure_tombstones")
    && sql.exec("SELECT 1 FROM space_erasure_tombstones WHERE tenant_id=? AND space_id=?", input.tenantId, input.spaceId).toArray().length) {
    return { status: "skipped", reason: "space_erased", deleted: 0, more: false };
  }
  if (tableExists(sql, "space_retention_policies")
    && sql.exec<{ archive_before_delete: number }>("SELECT archive_before_delete FROM space_retention_policies WHERE space_id=?", input.spaceId).toArray()[0]?.archive_before_delete) {
    return { status: "skipped", reason: "archive_before_delete", deleted: 0, more: false };
  }
  const limit = Math.max(1, Math.min(MAX_BATCH, Math.floor(input.limit)));
  const cutoff = new Date(now.getTime() - input.retentionDays * 86_400_000).toISOString();
  const hasHold = sql.exec<{ name: string }>("PRAGMA table_info(sessions)").toArray().some((column) => column.name === "retention_hold");
  const rows = sql.exec<{ id: string; session_id: string }>(
    `SELECT m.id,m.session_id FROM messages m JOIN sessions s ON s.id=m.session_id
      WHERE s.space_id=? AND s.tenant_id=? ${hasHold ? "AND s.retention_hold=0" : ""}
        AND datetime(m.created_at)<datetime(?)
      ORDER BY m.created_at, m.id LIMIT ?`,
    input.spaceId, input.tenantId, cutoff, limit + 1,
  ).toArray();
  const batch = rows.slice(0, limit);
  if (batch.length) {
    storage.transactionSync(() => {
      for (const row of batch) sql.exec("DELETE FROM messages WHERE id=? AND session_id=?", row.id, row.session_id);
      if (tableExists(sql, "space_retention_events")) {
        sql.exec(
          "INSERT INTO space_retention_events (id,tenant_id,space_id,action,actor_id,details_json,created_at) VALUES (?,?,?,?,?,?,?)",
          crypto.randomUUID(), input.tenantId, input.spaceId, "chat_retention_auto_deleted", "system",
          JSON.stringify({ deleted_messages: batch.length, retention_days: input.retentionDays, cutoff }), now.toISOString(),
        );
      }
    });
  }
  return { status: "swept", deleted: batch.length, more: rows.length > limit, cutoff };
}
