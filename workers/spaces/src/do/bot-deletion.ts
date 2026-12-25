import { execute, queryAll, queryOne } from "@naelao/db";
import { PROJECT_MEMORY_RETENTION_DAYS } from "./project-memory-retention.js";

type Sql = Parameters<typeof queryOne>[0];

// D03.M2.5: a deleted bot can be restored for 30 days; then its files are erased. Rows without
// erase_after (the older immediate delete) are never touched here.

export interface DueErasure { project_id: string; erase_tenant_id: string; erase_space_id: string; erase_cursor: string | null }
export interface DeletedBot { id: string; name: string; owner_user_id: string | null; deleted_at: string; restorable_until: string }

export function scheduleBotErasure(sql: Sql, input: { projectId: string; tenantId: string; spaceId: string; nowMs: number }): string {
  const until = new Date(input.nowMs + PROJECT_MEMORY_RETENTION_DAYS * 86_400_000).toISOString();
  // A repeated delete keeps the first date.
  execute(sql, "UPDATE project_deletion_tombstones SET erase_after=?, erase_tenant_id=?, erase_space_id=? WHERE project_id=? AND erase_after IS NULL",
    until, input.tenantId, input.spaceId, input.projectId);
  return queryOne<{ erase_after: string }>(sql, "SELECT erase_after FROM project_deletion_tombstones WHERE project_id=?", input.projectId)!.erase_after;
}

/** Deleted bots whose files are due for erasure. A legal hold on a bot keeps them. */
export function dueBotErasures(sql: Sql, nowMs: number): DueErasure[] {
  const now = new Date(nowMs).toISOString();
  return queryAll<DueErasure>(sql, `SELECT t.project_id, t.erase_tenant_id, t.erase_space_id, t.erase_cursor FROM project_deletion_tombstones t
    WHERE t.erase_after IS NOT NULL AND t.erase_after <= ? AND t.workspace_erased_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM project_memory_holds h WHERE h.project_id=t.project_id AND (h.expires_at IS NULL OR h.expires_at > ?))
      AND NOT EXISTS (SELECT 1 FROM projects p WHERE p.id=t.project_id AND p.status='active')
    ORDER BY t.erase_after LIMIT 5`, now, now);
}

export function recordErasureStep(sql: Sql, projectId: string, step: { cursor: string } | { erasedAtMs: number }): void {
  if ("cursor" in step) execute(sql, "UPDATE project_deletion_tombstones SET erase_cursor=? WHERE project_id=?", step.cursor, projectId);
  else execute(sql, "UPDATE project_deletion_tombstones SET erase_cursor=NULL, workspace_erased_at=? WHERE project_id=?", new Date(step.erasedAtMs).toISOString(), projectId);
}

export function hasPendingBotErasures(sql: Sql): boolean {
  return Boolean(queryOne(sql, "SELECT 1 AS found FROM project_deletion_tombstones WHERE erase_after IS NOT NULL AND workspace_erased_at IS NULL LIMIT 1"));
}

export function listRestorableBots(sql: Sql, spaceId: string, nowMs: number): DeletedBot[] {
  return queryAll<DeletedBot>(sql, `SELECT p.id, p.name, p.created_by AS owner_user_id, t.deleted_at, t.erase_after AS restorable_until
    FROM project_deletion_tombstones t JOIN projects p ON p.id=t.project_id
    WHERE p.space_id=? AND p.status='archived' AND p.entity_type IS NOT 'shared_project' AND t.erase_after > ? AND t.workspace_erased_at IS NULL AND t.erase_cursor IS NULL
    ORDER BY t.deleted_at DESC`, spaceId, new Date(nowMs).toISOString());
}

/** Restores a deleted bot inside its 30 days; false once that has passed or erasure has begun. */
export function restoreDeletedBot(sql: Sql, spaceId: string, projectId: string, nowMs: number): boolean {
  if (!listRestorableBots(sql, spaceId, nowMs).some((bot) => bot.id === projectId)) return false;
  execute(sql, "UPDATE projects SET status='active' WHERE id=?", projectId);
  execute(sql, "DELETE FROM project_deletion_tombstones WHERE project_id=?", projectId);
  return true;
}

// Tables whose rows belong only to the bot itself.
const BOT_ONLY_TABLES = ["project_scheduled_jobs", "event_triggers", "workspace_files", "local_grants", "connector_aliases"] as const;

/**
 * After the files: the bot's schedules, connector links and its owner's own chats with it. Chats with customers
 * follow the retention policy, and group chats belong to the people in them, so both are left.
 */
export function eraseBotRecords(sql: Sql, projectId: string): void {
  for (const table of BOT_ONLY_TABLES) execute(sql, `DELETE FROM ${table} WHERE project_id=?`, projectId);
  const chats = queryAll<{ id: string; session_id: string | null }>(sql, `SELECT t.id, t.session_id FROM threads t
    JOIN projects p ON p.id=t.project_id LEFT JOIN sessions s ON s.id=t.session_id
    WHERE t.project_id=? AND t.channel IS NULL AND (s.end_user_id IS NULL OR s.end_user_id=p.created_by)
      AND (t.created_by IS NULL OR t.created_by=p.created_by)
      AND NOT EXISTS (SELECT 1 FROM bot_group_memberships m WHERE m.group_thread_id=t.id)`, projectId);
  for (const chat of chats) {
    if (chat.session_id) {
      execute(sql, "DELETE FROM messages WHERE session_id=?", chat.session_id);
      execute(sql, "DELETE FROM agent_state WHERE session_id=?", chat.session_id);
    }
    // The thread row stays as a nameless stub so records that point at it still resolve.
    execute(sql, "UPDATE threads SET title='Deleted chat' WHERE id=?", chat.id);
    if (chat.session_id) execute(sql, "UPDATE sessions SET metadata='{}' WHERE id=?", chat.session_id);
  }
}
