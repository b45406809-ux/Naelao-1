import {
  applicableBotAppLevels,
  decideBotAppAction,
  isBotAppVisible,
  type BotAppGrantRow,
  type ConnectorActionKind,
} from "@naelao/types";

/**
 * Per-bot app permissions (migration 0318) at the one place every connector call passes: the hub
 * resolves the registered connection, so this is where a bot's grant is enforced regardless of
 * which agent path (mcp.call, Bash `naelao mcp call`, calendar alias, other prebuilts) sent it.
 *
 * The caller states the bot (`x-naelao-project-id`), the member it acts for (`x-naelao-user-id`),
 * the action kind it derived from connector action metadata (`x-naelao-connector-action-kind`;
 * anything but "read" is treated as write) and, for an asks_first grant, that the agent loop's
 * approval flow approved this exact call (`x-naelao-app-grant-approved: 1`). All of these arrive
 * only on internal-token-authenticated requests. A request without a project id is not a bot
 * action (status checks, admin listings) and is unaffected, as is any bot with no stored row.
 * A grant lookup failure fails closed for bot actions.
 */
export const APP_GRANT_KIND_HEADER = "x-naelao-connector-action-kind";
export const APP_GRANT_APPROVED_HEADER = "x-naelao-app-grant-approved";

export type BotAppGrantGateResult =
  | { ok: true }
  | { ok: false; status: 403 | 409 | 503; errorCode: string; message: string };

export function readActionKind(header: string | undefined | null): ConnectorActionKind {
  return header?.trim().toLowerCase() === "read" ? "read" : "write";
}

async function loadLevels(db: D1Database, scope: { tenantId: string; spaceId: string; appKey: string; projectId: string; userId: string }): Promise<string[]> {
  const { results } = await db.prepare(
    `SELECT app_key, project_id, owner_user_id, level FROM bot_app_grants
      WHERE tenant_id = ? AND space_id = ? AND app_key = ? AND project_id = ?
        AND (owner_user_id = '' OR owner_user_id = ?)`,
  ).bind(scope.tenantId, scope.spaceId, scope.appKey, scope.projectId, scope.userId || "\u0000").all<BotAppGrantRow>();
  return applicableBotAppLevels(results ?? [], { appKey: scope.appKey, projectId: scope.projectId, userId: scope.userId || undefined });
}

export async function checkBotAppGrant(
  db: D1Database,
  input: {
    tenantId: string;
    spaceId: string;
    appKey: string;
    projectId: string;
    userId: string;
    /** "list" = discovering the app's tools; "call" = running one. */
    operation: "list" | "call";
    kind: ConnectorActionKind;
    approved: boolean;
  },
): Promise<BotAppGrantGateResult> {
  if (!input.projectId) return { ok: true };
  let levels: string[];
  try {
    levels = await loadLevels(db, input);
  } catch {
    return { ok: false, status: 503, errorCode: "app_grant_unavailable", message: "This bot's app permissions could not be checked, so the app was not used" };
  }
  if (!isBotAppVisible(levels)) {
    return { ok: false, status: 403, errorCode: "app_grant_no_access", message: `This bot has no access to ${input.appKey}` };
  }
  if (input.operation === "list") return { ok: true };
  const decision = decideBotAppAction(levels, input.kind);
  if (decision === "deny") {
    return { ok: false, status: 403, errorCode: "app_grant_read_only", message: `This bot can only read from ${input.appKey}; this action would change something` };
  }
  if (decision === "approval" && !input.approved) {
    return { ok: false, status: 409, errorCode: "app_grant_approval_required", message: `This bot must ask before using ${input.appKey}` };
  }
  return { ok: true };
}
