/**
 * Per-bot app permissions inside a bot's run (Connected apps → "Who can touch what").
 *
 * The MCP hub is the authoritative gate (it re-reads bot_app_grants on every call). This module
 * makes the agent behave well in front of that gate:
 *   - no_access apps are not offered (mcp.list_servers omits them; list_tools/call refuse),
 *   - read refuses write/side-effect tools with a clear reason before a provider round trip,
 *   - asks_first routes mcp.call through the loop's existing approval flow, and only a call the
 *     approval flow approved carries the hub's approval confirmation header.
 * Action kind comes from the connector catalogue's declared operation metadata
 * (ConnectorOperation.kind); anything undeclared is a write.
 */
import {
  applicableBotAppLevels,
  decideBotAppAction,
  isBotAppVisible,
  type BotAppGrantDecision,
  type BotAppGrantRow,
  type ConnectorActionKind,
} from "@naelao/types";
import { getConnector } from "./catalogue.js";

export interface BotAppGrantScope {
  botAppGrants?: ReadonlyArray<BotAppGrantRow> | undefined;
  projectId?: string | undefined;
  userId?: string | undefined;
}

/** Read vs write from the catalogue's declared operation metadata. Unknown = write. */
export function connectorActionKind(appKey: string, toolName: string): ConnectorActionKind {
  const declared = getConnector(appKey)?.operations?.find((operation) => operation.name === toolName);
  return declared?.kind === "read" ? "read" : "write";
}

function levelsFor(env: BotAppGrantScope, appKey: string): string[] {
  if (!env.projectId || !env.botAppGrants?.length) return [];
  return applicableBotAppLevels(env.botAppGrants, { appKey, projectId: env.projectId, userId: env.userId });
}

/** Whether this bot may see the app at all. */
export function isAppOfferedToBot(env: BotAppGrantScope, appKey: string): boolean {
  return isBotAppVisible(levelsFor(env, appKey));
}

/** The run-start view of what this bot may do with one tool of one app. */
export function botAppDecision(env: BotAppGrantScope, appKey: string, toolName: string,
  kind: ConnectorActionKind = connectorActionKind(appKey, toolName)): BotAppGrantDecision {
  return decideBotAppAction(levelsFor(env, appKey), kind);
}

/** Whether any loaded grant could require approval — lets the loop skip name resolution otherwise. */
export function hasAsksFirstGrant(env: BotAppGrantScope): boolean {
  return Boolean(env.projectId) && (env.botAppGrants ?? []).some((row) => row.level === "asks_first" && row.project_id === env.projectId);
}

export function botAppRefusal(appKey: string, decision: BotAppGrantDecision, toolName: string, visible: boolean): Error {
  const error = new Error(!visible
    ? `This bot has no access to '${appKey}'. A Space owner or admin can change that under Connected apps → Who can touch what.`
    : decision === "deny"
      ? `This bot can only read from '${appKey}', and '${toolName}' would change something. Ask a Space owner or admin to allow Read & write.`
      : `This bot must ask before using '${appKey}', and '${toolName}' was not approved.`);
  (error as unknown as Record<string, unknown>)["appGrant"] = !visible ? "no_access" : decision === "deny" ? "read" : "asks_first";
  return error;
}

/** Load the rows that can apply to one bot's run. Never throws: the hub still enforces live. */
export async function loadBotAppGrantsForRun(
  db: D1Database | undefined,
  scope: { tenantId: string; spaceId: string; projectId?: string | undefined; userId?: string | undefined },
): Promise<BotAppGrantRow[]> {
  if (!db || !scope.tenantId || !scope.spaceId || !scope.projectId) return [];
  try {
    const { results } = await db.prepare(
      `SELECT app_key, project_id, owner_user_id, level FROM bot_app_grants
        WHERE tenant_id = ? AND space_id = ? AND project_id = ? AND (owner_user_id = '' OR owner_user_id = ?)`,
    ).bind(scope.tenantId, scope.spaceId, scope.projectId, scope.userId || "\u0000").all<BotAppGrantRow>();
    return results ?? [];
  } catch {
    return [];
  }
}
