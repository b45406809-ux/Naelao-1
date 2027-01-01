/** A person's signed-in account is theirs until they share it: checked before every tool listing and call. */
import { canUseConnection, isSignInConnection } from "@naelao/types";

/** Set by the agents worker only: the person this run acts for in private (their own chat or schedule). */
export const PRIVATE_USER_HEADER = "x-naelao-private-user";

interface OwnedRow { connector_provider?: string | null; auth_type?: string | null; connected_by?: string | null; shared?: number | null }

export async function spaceMembers(db: D1Database, spaceId: string, tenantId: string): Promise<Array<{ userId: string; role: string }>> {
  const { results } = await db.prepare(
    "SELECT end_user_id AS userId, role FROM space_members WHERE space_id = ? AND tenant_id = ? AND suspended_at IS NULL",
  ).bind(spaceId, tenantId).all<{ userId: string; role: string }>();
  return results ?? [];
}

export const connectionUsable = (row: OwnedRow, privateUserId: string, members: ReadonlyArray<{ userId: string; role: string }>): boolean =>
  canUseConnection({ signIn: isSignInConnection(row), shared: row.shared === 1, ownerId: row.connected_by ?? null, privateUserId, members });

/** The refusal to send, or null. A lookup that fails refuses. */
export async function checkConnectionOwner(db: D1Database, row: OwnedRow, scope: { spaceId: string; tenantId: string; privateUserId: string }):
  Promise<{ status: 403 | 503; errorCode: string; message: string } | null> {
  if (!isSignInConnection(row)) return null;
  let members: Array<{ userId: string; role: string }>;
  try { members = await spaceMembers(db, scope.spaceId, scope.tenantId); }
  catch { return { status: 503, errorCode: "connection_owner_unavailable", message: "Who may use this account could not be checked, so it was not used" }; }
  return connectionUsable(row, scope.privateUserId, members) ? null : { status: 403, errorCode: "connection_private",
    message: "This app account is private to whoever connected it, so it was not used here. It needs to be shared: that person (or a Space owner or admin, if it was connected before accounts had owners) opens Apps and chooses Share." };
}
