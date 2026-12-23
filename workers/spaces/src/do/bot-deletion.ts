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
    WHERE p.space_id=? AND p.status='archived' AND t.erase_after > ? AND t.workspace_erased_at IS NULL AND t.erase_cursor IS NULL
    ORDER BY t.deleted_at DESC`, spaceId, new Date(nowMs).toISOString());
}

/** Restores a deleted bot inside its 30 days; false once that has passed or erasure has begun. */
export function restoreDeletedBot(sql: Sql, spaceId: string, projectId: string, nowMs: number): boolean {
  if (!listRestorableBots(sql, spaceId, nowMs).some((bot) => bot.id === projectId)) return false;
  execute(sql, "UPDATE projects SET status='active' WHERE id=?", projectId);
  execute(sql, "DELETE FROM project_deletion_tombstones WHERE project_id=?", projectId);
  return true;
}
