/** Records who signed in to an app account and lets that person share it with the Space. The MCP hub enforces. */
import { isSignInConnection } from "@naelao/types";

interface Scope { tenantId: string; spaceId: string }
interface Row { name: string; connector_provider: string; auth_type: string; connected_by: string | null; shared: number }

async function members(db: D1Database, scope: Scope): Promise<Map<string, string>> {
  const { results } = await db.prepare(
    "SELECT end_user_id AS userId, role FROM space_members WHERE space_id = ? AND tenant_id = ? AND suspended_at IS NULL",
  ).bind(scope.spaceId, scope.tenantId).all<{ userId: string; role: string }>();
  return new Map((results ?? []).map((row) => [row.userId, row.role]));
}

async function rows(db: D1Database, scope: Scope): Promise<Row[]> {
  const { results } = await db.prepare("SELECT name, connector_provider, auth_type, connected_by, shared FROM mcp_servers WHERE space_id = ? AND tenant_id = ?")
    .bind(scope.spaceId, scope.tenantId).all<Row>();
  return results ?? [];
}

/** "held": another member's account is under this name. "left": its owner is gone, so it can be replaced. */
export async function connectionHolder(db: D1Database, scope: Scope, name: string, userId: string): Promise<"free" | "held" | "left"> {
  const owner = (await rows(db, scope)).find((row) => row.name === name)?.connected_by;
  if (!owner || owner === userId) return "free";
  return (await members(db, scope)).has(owner) ? "held" : "left";
}

/** The name for a further account of an app, or "limit" when this person has as many as their plan allows.
 *  With no account yet it is the app's own name. */
export async function nextAccountName(db: D1Database, scope: Scope, app: string, userId: string, limit: number): Promise<string | "limit"> {
  const { results } = await db.prepare("SELECT name, connected_by FROM mcp_servers WHERE space_id = ? AND tenant_id = ? AND COALESCE(app, name) = ?")
    .bind(scope.spaceId, scope.tenantId, app).all<{ name: string; connected_by: string | null }>();
  const rows = results ?? [];
  // An account from before owners were recorded counts, or the limit could be passed by one.
  if (rows.filter((row) => !row.connected_by || row.connected_by === userId).length >= limit) return "limit";
  const taken = new Set(rows.map((row) => row.name));
  let name = app;
  for (let n = 2; taken.has(name); n += 1) name = `${app}-${n}`;
  return name;
}

/** After a sign-in. The account is its owner's alone again unless the same person had already shared it. */
export async function recordConnectionOwner(db: D1Database, scope: Scope, name: string, userId: string, connectionId?: string): Promise<void> {
  if (!(await members(db, scope)).has(userId)) return;
  // A provider connection is only theirs if the registration really points at it.
  await db.prepare(`UPDATE mcp_servers SET shared = CASE WHEN connected_by = ? THEN shared ELSE 0 END, connected_by = ?
      WHERE space_id = ? AND tenant_id = ? AND name = ?${connectionId ? " AND provider_connection_id = ?" : ""}`)
    .bind(userId, userId, scope.spaceId, scope.tenantId, name, ...(connectionId ? [connectionId] : [])).run();
}

export interface ConnectedAccount { connector: string; shared: boolean; mine: boolean; unclaimed: boolean; can_share: boolean }

function mayShare(row: Row, userId: string, role: string | undefined): boolean {
  if (!role) return false;
  return row.connected_by ? row.connected_by === userId : role === "owner" || role === "admin";
}

export async function listConnectedAccounts(db: D1Database, scope: Scope, userId: string): Promise<ConnectedAccount[]> {
  const people = await members(db, scope);
  // With one person there is nothing to share.
  if (people.size < 2) return [];
  return (await rows(db, scope)).filter(isSignInConnection).map((row) => ({
    connector: row.name, shared: row.shared === 1, mine: row.connected_by === userId, unclaimed: !row.connected_by,
    can_share: mayShare(row, userId, people.get(userId)),
  }));
}

export async function setConnectionShared(db: D1Database, scope: Scope, name: string, userId: string, shared: boolean): Promise<"ok" | "not_found" | "forbidden"> {
  const row = (await rows(db, scope)).find((item) => item.name === name && isSignInConnection(item));
  if (!row) return "not_found";
  if (!mayShare(row, userId, (await members(db, scope)).get(userId))) return "forbidden";
  // Sharing an unclaimed account does not make it anyone's.
  await db.prepare("UPDATE mcp_servers SET shared = ? WHERE space_id = ? AND tenant_id = ? AND name = ?")
    .bind(shared ? 1 : 0, scope.spaceId, scope.tenantId, name).run();
  return "ok";
}
