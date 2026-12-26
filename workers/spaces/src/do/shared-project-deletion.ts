import { execute, queryAll, queryOne } from "@naelao/db";
import { scheduleBotErasure } from "./bot-deletion.js";
import { markProjectDeleted } from "./project-memory-retention.js";
import type { SharedResult } from "./shared-project-members.js";

// P24.18: the owner deletes an archived shared Project. It can be restored for 30 days (as a deleted bot can), then
// its chat and files are erased. A legal hold keeps them. Bots, people and every other Project are not touched.

type Sql = Parameters<typeof queryOne>[0];
const fail = (status: number, error_code: string): SharedResult => ({ status, body: { error_code } });

export function deleteSharedProject(sql: Sql, spaceId: string, projectId: string, actorId: string, tenantId: unknown, now: number): SharedResult {
  const found = queryOne<{ status: string; role: string }>(sql, `SELECT p.status, m.role FROM projects p
    JOIN shared_project_memberships m ON m.project_id = p.id AND m.principal_type = 'human' AND m.principal_id = ? AND m.status = 'active'
    WHERE p.id = ? AND p.space_id = ? AND p.entity_type = 'shared_project'`, actorId, projectId, spaceId);
  if (!found) return fail(404, "not_found");
  if (found.role !== "owner") return fail(403, "forbidden");
  if (found.status !== "archived") return fail(409, "not_archived");
  if (typeof tenantId !== "string" || !tenantId) return fail(400, "invalid_request");
  markProjectDeleted(sql, projectId, now);
  return { status: 200, body: { id: projectId, deletes_after: scheduleBotErasure(sql, { projectId, tenantId, spaceId, nowMs: now }) } };
}

/** Restoring takes the deletion back, unless erasing has already begun. */
export function cancelSharedDeletion(sql: Sql, projectId: string): boolean {
  const row = queryOne<{ erase_cursor: string | null; workspace_erased_at: string | null }>(sql,
    "SELECT erase_cursor, workspace_erased_at FROM project_deletion_tombstones WHERE project_id = ?", projectId);
  if (!row) return true;
  if (row.erase_cursor || row.workspace_erased_at) return false;
  execute(sql, "DELETE FROM project_deletion_tombstones WHERE project_id = ?", projectId);
  return true;
}

export const isSharedProject = (sql: Sql, projectId: string): boolean =>
  Boolean(queryOne(sql, "SELECT 1 AS found FROM projects WHERE id = ? AND entity_type = 'shared_project'", projectId));

/** One bounded step: the files its chats wrote, then the chats themselves. True once nothing is left. */
export async function eraseSharedProject(sql: Sql, bucket: R2Bucket, spaceId: string, projectId: string,
  transaction: (change: () => void) => void): Promise<boolean> {
  const threads = queryAll<{ id: string; session_id: string | null }>(sql, "SELECT id, session_id FROM threads WHERE project_id = ?", projectId);
  for (const thread of threads) {
    const page = await bucket.list({ prefix: `spaces/${spaceId}/groups/${thread.id}/workspace/`, limit: 500 });
    if (page.objects.length) await bucket.delete(page.objects.map((object) => object.key));
    if (page.truncated) return false;
  }
  transaction(() => {
    for (const thread of threads) {
      if (thread.session_id) {
        execute(sql, "DELETE FROM messages WHERE session_id = ?", thread.session_id);
        execute(sql, "DELETE FROM agent_state WHERE session_id = ?", thread.session_id);
        execute(sql, "UPDATE sessions SET metadata = '{}' WHERE id = ?", thread.session_id);
      }
      // The thread stays as a nameless stub so records that point at it still resolve.
      execute(sql, "UPDATE threads SET title = 'Deleted chat' WHERE id = ?", thread.id);
    }
    for (const thread of threads) {
      for (const table of ["bot_group_board_votes", "bot_group_board_events", "bot_group_board_tasks"])
        execute(sql, `DELETE FROM ${table} WHERE group_thread_id = ?`, thread.id);
    }
    execute(sql, "DELETE FROM shared_project_schedules WHERE project_id = ?", projectId);
    execute(sql, "DELETE FROM shared_project_funding WHERE project_id = ?", projectId);
    execute(sql, "DELETE FROM shared_project_apps WHERE project_id = ?", projectId);
    execute(sql, "UPDATE projects SET name = 'Deleted project ' || id WHERE id = ?", projectId);
  });
  return true;
}
