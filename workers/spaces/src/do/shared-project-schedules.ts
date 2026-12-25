import { execute, queryAll, queryOne } from "@naelao/db";
import { resolveRunAuthority, type SharedResult } from "./shared-project-members.js";

// P24.11: "ask this Project's bot this, in the Project chat, at these times, as me". A schedule holds no authority of
// its own: every run resolves the creator's and the bot's grants again, and pauses when they no longer hold.
// Design: docs/research/shared-project-schedules-design.md.

type Sql = Parameters<typeof queryOne>[0];
export const MIN_INTERVAL_MINUTES = 60;
const MAX_INTERVAL_MINUTES = 30 * 24 * 60;
const MAX_ACTIVE_PER_PROJECT = 10;
const MAX_FAILURES = 3;

export interface SharedSchedule {
  id: string; space_id: string; tenant_id: string; project_id: string; thread_id: string; bot_id: string;
  created_by: string; caller_role: string; text: string; every_minutes: number | null; next_at: number | null;
  status: "active" | "paused" | "done"; reason: string | null; failures: number; last_run_at: number | null; created_at: string;
}

const fail = (status: number, error_code: string): SharedResult => ({ status, body: { error_code } });
const notFound = () => fail(404, "not_found");
const member = (sql: Sql, spaceId: string, projectId: string, userId: string) => queryOne<{ role: string }>(sql,
  `SELECT m.role FROM shared_project_memberships m
     JOIN projects p ON p.id = m.project_id AND p.entity_type = 'shared_project' AND p.space_id = m.space_id
     JOIN space_members live ON live.space_id = m.space_id AND live.user_id = m.principal_id
    WHERE m.project_id = ? AND m.space_id = ? AND m.principal_type = 'human' AND m.principal_id = ? AND m.status = 'active'`,
  projectId, spaceId, userId);
const one = (sql: Sql, id: string) => queryOne<SharedSchedule>(sql, "SELECT * FROM shared_project_schedules WHERE id = ?", id);

export function createSchedule(sql: Sql, spaceId: string, projectId: string, actorId: string, input: Record<string, unknown>, now: number): SharedResult {
  const text = typeof input.text === "string" ? input.text.trim() : "";
  const every = input.every_minutes ?? null;
  const first = input.first_at ?? (typeof every === "number" ? now + every * 60_000 : null);
  if (!text || text.length > 4_000) return fail(400, "invalid_text");
  if (every !== null && (!Number.isSafeInteger(every) || (every as number) < MIN_INTERVAL_MINUTES || (every as number) > MAX_INTERVAL_MINUTES)) return fail(400, "invalid_interval");
  if (!Number.isSafeInteger(first) || (first as number) < now || (first as number) > now + 366 * 86_400_000) return fail(400, "invalid_time");
  if (typeof input.tenant_id !== "string" || typeof input.caller_role !== "string") return fail(400, "invalid_request");
  const authority = resolveRunAuthority(sql, spaceId, projectId, actorId, input.bot_id, input.thread_id, text);
  if (authority.status !== 200) return authority;
  const active = queryOne<{ n: number }>(sql, "SELECT COUNT(*) AS n FROM shared_project_schedules WHERE project_id = ? AND status = 'active'", projectId)!.n;
  if (active >= MAX_ACTIVE_PER_PROJECT) return fail(409, "too_many_schedules");
  const id = crypto.randomUUID();
  const botId = (authority.body.performer as { acting_bot_id: string }).acting_bot_id;
  execute(sql, `INSERT INTO shared_project_schedules(id,space_id,tenant_id,project_id,thread_id,bot_id,created_by,caller_role,text,every_minutes,next_at,status,failures,created_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,'active',0,?)`, id, spaceId, input.tenant_id, projectId, input.thread_id as string, botId, actorId, input.caller_role,
    text, every as number | null, first as number, new Date(now).toISOString());
  return { status: 201, body: shown(one(sql, id)!) };
}

/** What a member sees: not the fields kept to run it. */
function shown({ tenant_id: _t, caller_role: _r, ...row }: SharedSchedule): Record<string, unknown> {
  return row;
}

export function listSchedules(sql: Sql, spaceId: string, projectId: string, actorId: string): SharedResult {
  if (!member(sql, spaceId, projectId, actorId)) return notFound();
  const data = queryAll<SharedSchedule>(sql, "SELECT * FROM shared_project_schedules WHERE project_id = ? AND space_id = ? ORDER BY created_at DESC LIMIT 50", projectId, spaceId);
  return { status: 200, body: { data: data.map(shown), count: data.length } };
}

/** Its creator or the Project's owner stops it; only its creator starts it again, because it runs as them. */
export function changeSchedule(sql: Sql, spaceId: string, projectId: string, actorId: string, scheduleId: string,
  action: "pause" | "resume" | "delete", now: number, botId?: unknown): SharedResult {
  const actor = member(sql, spaceId, projectId, actorId);
  const row = one(sql, scheduleId);
  if (!actor || !row || row.project_id !== projectId || row.space_id !== spaceId) return notFound();
  if (row.created_by !== actorId && (action === "resume" || actor.role !== "owner")) return fail(403, "forbidden");
  if (action === "delete") {
    execute(sql, "DELETE FROM shared_project_schedules WHERE id = ?", row.id);
    return { status: 200, body: { id: row.id, deleted: true } };
  }
  if (action === "pause") {
    execute(sql, "UPDATE shared_project_schedules SET status = 'paused', reason = 'paused_by_person' WHERE id = ? AND status = 'active'", row.id);
  } else {
    if (row.status !== "paused") return fail(409, "not_paused");
    // P24.11: its creator may give a paused job to another bot; it is never swapped without being asked.
    const bot = typeof botId === "string" && botId ? botId : row.bot_id;
    const authority = resolveRunAuthority(sql, spaceId, projectId, actorId, bot, row.thread_id);
    if (authority.status !== 200) return authority;
    const next = row.every_minutes ? nextSlot(row.next_at ?? now, row.every_minutes, now) : Math.max(row.next_at ?? now, now);
    execute(sql, "UPDATE shared_project_schedules SET status = 'active', reason = NULL, failures = 0, next_at = ?, bot_id = ? WHERE id = ?", next, bot, row.id);
  }
  return { status: 200, body: { id: row.id, status: one(sql, row.id)!.status } };
}

/** The first slot after `now` on the schedule's own rhythm: missed times are run once, never as a backlog. */
const nextSlot = (from: number, everyMinutes: number, now: number): number => {
  const step = everyMinutes * 60_000;
  return from > now ? from : from + (Math.floor((now - from) / step) + 1) * step;
};

/** Takes due occurrences. Each is moved on before anything runs, so a restart or a repeat cannot run it twice. */
export function claimDueSchedules(sql: Sql, now: number, limit: number): Array<SharedSchedule & { due_at: number }> {
  const due = queryAll<SharedSchedule>(sql, "SELECT * FROM shared_project_schedules WHERE status = 'active' AND next_at <= ? ORDER BY next_at LIMIT ?", now, limit);
  return due.map((row) => {
    execute(sql, "UPDATE shared_project_schedules SET next_at = ?, status = ?, last_run_at = ? WHERE id = ? AND next_at = ?",
      row.every_minutes ? nextSlot(row.next_at!, row.every_minutes, now) : null, row.every_minutes ? "active" : "done", now, row.id, row.next_at);
    return { ...row, due_at: row.next_at! };
  });
}

export function settleSchedule(sql: Sql, id: string, error: string | null): void {
  if (!error) { execute(sql, "UPDATE shared_project_schedules SET failures = 0, reason = NULL WHERE id = ?", id); return; }
  execute(sql, `UPDATE shared_project_schedules SET failures = failures + 1, reason = ?,
    status = CASE WHEN status = 'active' AND failures + 1 >= ? THEN 'paused' ELSE status END WHERE id = ?`, error.slice(0, 120), MAX_FAILURES, id);
}

export function pauseSchedule(sql: Sql, id: string, reason: string): void {
  execute(sql, "UPDATE shared_project_schedules SET status = 'paused', reason = ? WHERE id = ?", reason.slice(0, 120), id);
}

/** After an archive or a removal: pause at once whatever may no longer run, so restoring never silently resumes it. */
export function pauseBrokenSchedules(sql: Sql, spaceId: string, projectId: string): void {
  for (const row of queryAll<SharedSchedule>(sql, "SELECT * FROM shared_project_schedules WHERE project_id = ? AND status = 'active'", projectId)) {
    const authority = resolveRunAuthority(sql, spaceId, projectId, row.created_by, row.bot_id, row.thread_id);
    if (authority.status !== 200) pauseSchedule(sql, row.id, String(authority.body.error_code));
  }
}

export function nextScheduleAt(sql: Sql): number | null {
  return queryOne<{ at: number | null }>(sql, "SELECT MIN(next_at) AS at FROM shared_project_schedules WHERE status = 'active'")?.at ?? null;
}
