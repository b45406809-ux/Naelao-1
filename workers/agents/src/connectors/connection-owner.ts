/** Records who signed in to an app account and lets that person share it with the Space. The MCP hub enforces. */
import { isSignInConnection } from "@naelao/types";

interface Scope { tenantId: string; spaceId: string }
interface Row { id: string; name: string; connector_provider: string; auth_type: string; connected_by: string | null; shared: number;
  app: string | null; label: string | null; provider_connection_id: string | null }

async function members(db: D1Database, scope: Scope): Promise<Map<string, string>> {
  const { results } = await db.prepare(
    "SELECT end_user_id AS userId, role FROM space_members WHERE space_id = ? AND tenant_id = ? AND suspended_at IS NULL",
  ).bind(scope.spaceId, scope.tenantId).all<{ userId: string; role: string }>();
  return new Map((results ?? []).map((row) => [row.userId, row.role]));
}

async function rows(db: D1Database, scope: Scope): Promise<Row[]> {
  const { results } = await db.prepare("SELECT id, name, connector_provider, auth_type, connected_by, shared, app, label, provider_connection_id FROM mcp_servers WHERE space_id = ? AND tenant_id = ?")
    .bind(scope.spaceId, scope.tenantId).all<Row>();
  return results ?? [];
}

/** "held": another member's account is under this name. "left": its owner is gone, so it can be replaced. */
export async function connectionHolder(db: D1Database, scope: Scope, name: string, userId: string): Promise<"free" | "held" | "left"> {
  const owner = (await rows(db, scope)).find((row) => row.name === name)?.connected_by;
  if (!owner || owner === userId) return "free";
  return (await members(db, scope)).has(owner) ? "held" : "left";
}

/** Where a sign-in to an app goes for this person: back onto their own account (a reconnect), or under the next
 *  free name. With `another`, always a further account. "limit" when they have as many as their plan allows.
 *  An account from before owners were recorded counts as an owner's or admin's. */
export async function accountNameFor(db: D1Database, scope: Scope, input: { app: string; userId: string; limit: number; admin: boolean; another: boolean }):
  Promise<{ name: string; existing: boolean } | "limit"> {
  const inApp = (await rows(db, scope)).filter((row) => (row.app ?? row.name) === input.app);
  const mine = inApp.filter((row) => row.connected_by === input.userId || (!row.connected_by && input.admin));
  if (!input.another && mine.length) return { name: (mine.find((row) => row.name === input.app) ?? mine[0]!).name, existing: true };
  if (mine.length >= input.limit) return "limit";
  const taken = new Set(inApp.map((row) => row.name));
  let name = input.app;
  for (let n = 2; taken.has(name); n += 1) name = `${input.app}-${n}`;
  return { name, existing: inApp.length > 0 };
}

/** Whether an action may use an account shared with the Space (or one with no recorded owner) that is not this
 *  person's, which the sharer or an admin approves (P28.15). Unsure answers yes. */
export async function usesBusinessAccount(db: D1Database | undefined, scope: Scope, userId: string, action: string, input: unknown): Promise<boolean> {
  if (!db) return false;
  try {
    const all = await rows(db, scope);
    const business = all.filter((row) => row.connected_by !== userId && (row.shared === 1 || !row.connected_by));
    if (!business.length) return false;
    const server = action === "mcp.call" ? (input as { server?: unknown } | null)?.server : undefined;
    if (typeof server === "string") return !all.some((row) => row.connected_by === userId && (row.name === server || row.id === server));
    const text = `${action} ${JSON.stringify(input) ?? ""}`.toLowerCase().split(/[^a-z0-9-]+/);
    return business.some((row) => [row.name, row.id, row.app].some((ref) => ref && text.includes(ref.toLowerCase())));
  } catch {
    return true;
  }
}

/** Who shared the account a direct app call uses: they approve it along with the admins (P28.15), seeing that call
 *  and nothing else. Only `mcp.call` names its account; a script or a helper goes to the admins alone. */
export async function sharedAccountOwner(db: D1Database | undefined, scope: Scope, action: string, input: unknown): Promise<string | undefined> {
  const server = action === "mcp.call" ? (input as { server?: unknown } | null)?.server : undefined;
  if (!db || typeof server !== "string") return undefined;
  const row = await db.prepare("SELECT connected_by FROM mcp_servers WHERE space_id = ? AND tenant_id = ? AND (name = ? OR id = ?) AND shared = 1")
    .bind(scope.spaceId, scope.tenantId, server, server).first<{ connected_by: string | null }>().catch(() => null);
  return row?.connected_by ?? undefined;
}

/** After a sign-in. The account is its owner's alone again unless the same person had already shared it. */
export async function recordConnectionOwner(db: D1Database, scope: Scope, name: string, userId: string, connectionId?: string): Promise<void> {
  if (!(await members(db, scope)).has(userId)) return;
  // A provider connection is only theirs if the registration really points at it.
  await db.prepare(`UPDATE mcp_servers SET shared = CASE WHEN connected_by = ? THEN shared ELSE 0 END, connected_by = ?
      WHERE space_id = ? AND tenant_id = ? AND name = ?${connectionId ? " AND provider_connection_id = ?" : ""}`)
    .bind(userId, userId, scope.spaceId, scope.tenantId, name, ...(connectionId ? [connectionId] : [])).run();
}

export interface ConnectedAccount { connector: string; app: string; label: string | null; shared: boolean; mine: boolean; unclaimed: boolean;
  can_share: boolean; can_manage: boolean }

/** Whoever connected an account names, shares and disconnects it. One nobody is recorded for, or whose owner has
 *  left, is for the Space's owner and admins to clear up. */
function mayManage(row: Row, userId: string, people: Map<string, string>): boolean {
  const role = people.get(userId);
  if (!role) return false;
  if (row.connected_by === userId) return true;
  return (!row.connected_by || !people.has(row.connected_by)) && (role === "owner" || role === "admin");
}

function mayShare(row: Row, userId: string, role: string | undefined): boolean {
  if (!role) return false;
  return row.connected_by ? row.connected_by === userId : role === "owner" || role === "admin";
}

export async function listConnectedAccounts(db: D1Database, scope: Scope, userId: string): Promise<ConnectedAccount[]> {
  const people = await members(db, scope);
  if (!people.has(userId)) return [];
  return (await rows(db, scope)).filter(isSignInConnection).map((row) => {
    const mine = row.connected_by === userId;
    return {
      connector: row.name, app: row.app ?? row.name, shared: row.shared === 1, mine, unclaimed: !row.connected_by,
      // Another person's name for their own account can say which address it is.
      label: mine || row.shared === 1 || !row.connected_by ? row.label : null,
      // With one person there is nothing to share.
      can_share: people.size > 1 && mayShare(row, userId, people.get(userId)),
      can_manage: mayManage(row, userId, people),
    };
  });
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

/** The account by this name, if this person may name or disconnect it. */
export async function manageableConnection(db: D1Database, scope: Scope, name: string, userId: string):
  Promise<{ id: string; provider: string; connectionId: string | null } | "not_found" | "forbidden"> {
  const row = (await rows(db, scope)).find((item) => item.name === name && isSignInConnection(item));
  if (!row) return "not_found";
  if (!mayManage(row, userId, await members(db, scope))) return "forbidden";
  return { id: row.id, provider: row.connector_provider, connectionId: row.provider_connection_id };
}

export async function setConnectionLabel(db: D1Database, scope: Scope, id: string, label: string): Promise<void> {
  await db.prepare("UPDATE mcp_servers SET label = ? WHERE id = ? AND space_id = ? AND tenant_id = ?")
    .bind(label.replace(/\s+/g, " ").trim().slice(0, 60) || null, id, scope.spaceId, scope.tenantId).run();
}

/** What bots were allowed on an account goes with it, so the next account under its name starts afresh. */
export async function forgetConnectionGrants(db: D1Database, scope: Scope, name: string): Promise<void> {
  await db.prepare("DELETE FROM bot_app_grants WHERE tenant_id = ? AND space_id = ? AND app_key = ?").bind(scope.tenantId, scope.spaceId, name).run();
}
