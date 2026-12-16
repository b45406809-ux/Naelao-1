import { missingToolScopes } from "./connector-policy.js";

/**
 * D11.8.7: the single scope gate for MCP tool calls. Both the alias route and the direct
 * server-id route resolve the granting alias here, so a server-id call cannot skip the scope
 * check that an alias call passes.
 *
 * - aliasId given (the alias route forwards it): that alias must belong to this server and be
 *   visible to the caller, and its granted scopes decide.
 * - no aliasId: the highest-priority alias visible to the caller decides. If the server has
 *   aliases but none is visible, the call is denied. A server with no aliases at all is a
 *   direct, owner-configured connector and returns "none" (no alias-level scope to check).
 */

export type ToolGrant =
  | { kind: "none" }
  | { kind: "denied" }
  | { kind: "granted"; aliasId: string; scope: string; grantedScopes: string[] };

export interface ToolGrantInput {
  tenantId: string;
  spaceId: string;
  serverId: string;
  userId: string;
  projectId: string;
  aliasId: string;
  requestedScope: string;
}

interface AliasRow { id: string; scope: string; user_id: string | null; project_id: string | null; granted_scopes_json: string }

function parseGranted(json: string): string[] {
  try {
    const parsed = JSON.parse(json) as unknown;
    return Array.isArray(parsed) ? parsed.filter((scope): scope is string => typeof scope === "string") : [];
  } catch {
    return []; // corrupt scope metadata fails closed: write actions need re-authorization
  }
}

function granted(row: AliasRow): ToolGrant {
  return { kind: "granted", aliasId: row.id, scope: row.scope, grantedScopes: parseGranted(row.granted_scopes_json) };
}

export async function resolveServerToolGrant(db: D1Database, input: ToolGrantInput): Promise<ToolGrant> {
  if (input.aliasId) {
    const row = await db.prepare(
      `SELECT id, scope, user_id, project_id, granted_scopes_json FROM connector_aliases
       WHERE id=? AND tenant_id=? AND space_id=? AND server_id=? LIMIT 1`
    ).bind(input.aliasId, input.tenantId, input.spaceId, input.serverId).first<AliasRow>();
    if (!row) return { kind: "denied" };
    if (row.scope === "user" && row.user_id !== input.userId) return { kind: "denied" };
    if (row.scope === "project" && row.project_id !== input.projectId) return { kind: "denied" };
    return granted(row);
  }

  const storedRequired = input.requestedScope === "space_shared" ? "space" : input.requestedScope === "project_bound" ? "project" : input.requestedScope === "user_personal" ? "user" : "";
  const anyAlias = await db.prepare("SELECT 1 AS present FROM connector_aliases WHERE tenant_id=? AND space_id=? AND server_id=? LIMIT 1")
    .bind(input.tenantId, input.spaceId, input.serverId).first();
  if (!anyAlias) return { kind: "none" };

  const best = await db.prepare(
    `SELECT id, scope, user_id, project_id, granted_scopes_json FROM connector_aliases
     WHERE tenant_id=? AND space_id=? AND server_id=?
       AND ((scope='user' AND user_id=?) OR (scope='project' AND project_id=?) OR scope='space')
       AND (?='' OR scope=?)
     ORDER BY CASE scope WHEN 'user' THEN 3 WHEN 'project' THEN 2 ELSE 1 END DESC LIMIT 1`
  ).bind(input.tenantId, input.spaceId, input.serverId, input.userId, input.projectId, storedRequired, storedRequired).first<AliasRow>();
  if (!best) return { kind: "denied" };
  return granted(best);
}

export { missingToolScopes };
