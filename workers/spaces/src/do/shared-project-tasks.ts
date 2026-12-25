import { execute, queryAll, queryOne } from "@naelao/db";
import type { SharedResult } from "./shared-project-members.js";

// P24.14: the Project's task board, for its people. It reads the same rows a Group's board did, so tasks brought over
// by a conversion are still there.

type Sql = Parameters<typeof queryOne>[0];
const MAX_TASKS = 200;
const fail = (status: number, error_code: string): SharedResult => ({ status, body: { error_code } });

/** The Project's chat thread, for a current member. An archived Project is its owner's alone. */
function thread(sql: Sql, spaceId: string, projectId: string, userId: string): string | null {
  return queryOne<{ id: string }>(sql, `SELECT t.id FROM projects p
    JOIN shared_project_memberships m ON m.project_id = p.id AND m.principal_type = 'human' AND m.principal_id = ? AND m.status = 'active'
    JOIN space_members live ON live.space_id = p.space_id AND live.user_id = m.principal_id
    JOIN threads t ON t.project_id = p.id AND t.thread_kind = 'primary'
    WHERE p.id = ? AND p.space_id = ? AND p.entity_type = 'shared_project' AND (p.status != 'archived' OR m.role = 'owner')
    ORDER BY t.created_at LIMIT 1`, userId, projectId, spaceId)?.id ?? null;
}

const COLUMNS = "task_id, title, description, status, submission, created_at, updated_at";

export function listTasks(sql: Sql, spaceId: string, projectId: string, actorId: string): SharedResult {
  const threadId = thread(sql, spaceId, projectId, actorId);
  if (!threadId) return fail(404, "not_found");
  const data = queryAll(sql, `SELECT ${COLUMNS} FROM bot_group_board_tasks WHERE space_id = ? AND group_thread_id = ? ORDER BY created_at, task_id LIMIT ${MAX_TASKS}`, spaceId, threadId);
  return { status: 200, body: { data } };
}

export function addTask(sql: Sql, spaceId: string, projectId: string, actorId: string, input: Record<string, unknown>, now: number): SharedResult {
  const threadId = thread(sql, spaceId, projectId, actorId);
  if (!threadId) return fail(404, "not_found");
  const title = typeof input.title === "string" ? input.title.trim() : "";
  if (!title || title.length > 160) return fail(400, "invalid_title");
  if (typeof input.tenant_id !== "string") return fail(400, "invalid_request");
  const count = queryOne<{ n: number }>(sql, "SELECT COUNT(*) AS n FROM bot_group_board_tasks WHERE space_id = ? AND group_thread_id = ?", spaceId, threadId)!.n;
  if (count >= MAX_TASKS) return fail(409, "too_many_tasks");
  const id = crypto.randomUUID(), at = new Date(now).toISOString();
  execute(sql, `INSERT INTO bot_group_board_tasks(task_id,tenant_id,space_id,group_thread_id,title,description,status,created_by_bot_id,created_at,updated_at)
    VALUES(?,?,?,?,?,'','open',?,?,?)`, id, input.tenant_id, spaceId, threadId, title, `person:${actorId}`, at, at);
  return { status: 201, body: queryOne<Record<string, unknown>>(sql, `SELECT ${COLUMNS} FROM bot_group_board_tasks WHERE task_id = ?`, id)! };
}

export function setTaskDone(sql: Sql, spaceId: string, projectId: string, actorId: string, taskId: string, done: boolean, now: number): SharedResult {
  const threadId = thread(sql, spaceId, projectId, actorId);
  if (!threadId || !queryOne(sql, "SELECT 1 AS found FROM bot_group_board_tasks WHERE task_id = ? AND space_id = ? AND group_thread_id = ?", taskId, spaceId, threadId))
    return fail(404, "not_found");
  execute(sql, "UPDATE bot_group_board_tasks SET status = ?, updated_at = ? WHERE task_id = ? AND space_id = ?", done ? "accepted" : "open", new Date(now).toISOString(), taskId, spaceId);
  return { status: 200, body: { task_id: taskId, status: done ? "accepted" : "open" } };
}
