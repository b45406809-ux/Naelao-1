import { execute, queryAll, queryOne } from "@naelao/db";
import type { SharedResult } from "./shared-project-members.js";

/** P24.09c: a Project's own business connections. Each is an account connected for this Project only, so no bot
 *  brings its owner's apps in and no other Project sees it. The connection id stays server-side. */
type Sql = Parameters<typeof queryOne>[0];
const fail = (status: number, error_code: string): SharedResult => ({ status, body: { error_code } });
const APP = /^[a-z0-9][a-z0-9_-]{0,63}$/;

function role(sql: Sql, spaceId: string, projectId: string, actorId: string): string | null {
  return queryOne<{ role: string }>(sql,
    `SELECT m.role FROM shared_project_memberships m JOIN projects p ON p.id = m.project_id AND p.space_id = m.space_id
      WHERE m.project_id = ? AND m.space_id = ? AND m.principal_type = 'human' AND m.principal_id = ? AND m.status = 'active' AND p.status = 'active'`,
    projectId, spaceId, actorId)?.role ?? null;
}
const manages = (value: string | null) => value === "owner" || value === "admin";

export function listApps(sql: Sql, spaceId: string, projectId: string, actorId: string): SharedResult {
  const actor = role(sql, spaceId, projectId, actorId);
  if (!actor) return fail(404, "not_found");
  return { status: 200, body: { manage: manages(actor), data: queryAll<Record<string, unknown>>(sql,
    "SELECT app, connected_by, connected_at FROM shared_project_apps WHERE project_id = ? ORDER BY app", projectId) } };
}

/** Called only by the server, after Composio confirms the sign-in; who connected is checked again here. */
export function saveApp(sql: Sql, spaceId: string, projectId: string, actorId: string, input: { app?: unknown; connection_id?: unknown }, now: string): SharedResult {
  const actor = role(sql, spaceId, projectId, actorId);
  if (!actor) return fail(404, "not_found");
  if (!manages(actor)) return fail(403, "forbidden");
  if (typeof input.app !== "string" || !APP.test(input.app) || typeof input.connection_id !== "string" || !input.connection_id) return fail(400, "bad_request");
  execute(sql, `INSERT INTO shared_project_apps(project_id, app, connection_id, connected_by, connected_at) VALUES(?,?,?,?,?)
    ON CONFLICT(project_id, app) DO UPDATE SET connection_id = excluded.connection_id, connected_by = excluded.connected_by, connected_at = excluded.connected_at`,
    projectId, input.app, input.connection_id, actorId, now);
  return { status: 200, body: { app: input.app } };
}

export function removeApp(sql: Sql, spaceId: string, projectId: string, actorId: string, app: string): SharedResult {
  const actor = role(sql, spaceId, projectId, actorId);
  if (!actor) return fail(404, "not_found");
  if (!manages(actor)) return fail(403, "forbidden");
  execute(sql, "DELETE FROM shared_project_apps WHERE project_id = ? AND app = ?", projectId, app);
  return { status: 200, body: { app } };
}

export const runApps = (sql: Sql, projectId: string) => queryAll<{ app: string; connection_id: string }>(sql,
  "SELECT app, connection_id FROM shared_project_apps WHERE project_id = ? ORDER BY app", projectId);
