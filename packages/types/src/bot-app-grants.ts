// Per-bot app permissions ("Who can touch what" on Connected apps).
//
// A grant narrows what one bot (project) may do with one connected app in a Space. Storage is
// migration 0318's bot_app_grants: one row per (tenant, space, app key, owner, project). The app
// key is the registered connection's name (mcp_servers.name: the catalogue connector id or the
// directory slug). owner_user_id is '' for a business (shared) connection and the member's own id
// for a personal connection, which only that member may restrict.
//
// No row means today's behaviour exactly: the bot may read and write through the connection
// (business connections reach every bot, personal ones still resolve only for their owner). Every
// stored level is therefore a restriction, never a broadening.

export const BOT_APP_GRANT_LEVELS = ["no_access", "asks_first", "read", "read_write"] as const;
export type BotAppGrantLevel = (typeof BOT_APP_GRANT_LEVELS)[number];

/** The level that applies when no row exists. */
export const DEFAULT_BOT_APP_GRANT_LEVEL: BotAppGrantLevel = "read_write";

export const BOT_APP_GRANT_LABELS: Readonly<Record<BotAppGrantLevel, string>> = Object.freeze({
  read_write: "Read & write",
  read: "Read",
  asks_first: "Asks first",
  no_access: "No access",
});

/** read = only pulls data; write = sends, posts, changes or deletes something. Unknown is write. */
export type ConnectorActionKind = "read" | "write";

/** allow: run as today. approval: run only after the existing approval flow approves it. deny: refuse. */
export type BotAppGrantDecision = "allow" | "approval" | "deny";

export interface BotAppGrantRow {
  app_key: string;
  project_id: string;
  owner_user_id: string;
  level: string;
}

export function isBotAppGrantLevel(value: unknown): value is BotAppGrantLevel {
  return typeof value === "string" && (BOT_APP_GRANT_LEVELS as readonly string[]).includes(value);
}

/** A connection key as stored by mcp-hub (catalogue ids, directory slugs, custom names). */
export function isValidBotAppKey(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value);
}

/** Project (bot) ids are opaque, but never empty, never long and never carry separators. */
export function isValidBotProjectId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value);
}

/** What one level allows for one action kind. */
export function decideForLevel(level: BotAppGrantLevel, kind: ConnectorActionKind): BotAppGrantDecision {
  switch (level) {
    case "no_access": return "deny";
    case "asks_first": return "approval";
    case "read": return kind === "read" ? "allow" : "deny";
    case "read_write": return "allow";
  }
}

const DECISION_RANK: Record<BotAppGrantDecision, number> = { allow: 0, approval: 1, deny: 2 };

/**
 * The decision for an action given every level that applies to it (the business row and, when the
 * run acts for a member, that member's own row). The most restrictive wins; an empty list is
 * today's behaviour. An unrecognised stored level fails closed.
 */
export function decideBotAppAction(levels: readonly string[], kind: ConnectorActionKind): BotAppGrantDecision {
  let decision: BotAppGrantDecision = "allow";
  for (const level of levels) {
    const next = isBotAppGrantLevel(level) ? decideForLevel(level, kind) : "deny";
    if (DECISION_RANK[next] > DECISION_RANK[decision]) decision = next;
  }
  return decision;
}

/** Whether a bot can see the app at all (any level other than no_access, or no row). */
export function isBotAppVisible(levels: readonly string[]): boolean {
  return levels.every((level) => isBotAppGrantLevel(level) && level !== "no_access");
}

/**
 * Levels that apply to one bot using one app. Business rows (owner '') always apply; a member's
 * personal row applies only to runs acting for that member. Rows for other apps, bots or owners
 * are ignored, so one tenant's or member's settings never leak into another's runs.
 */
export function applicableBotAppLevels(
  rows: readonly BotAppGrantRow[],
  scope: { appKey: string; projectId: string; userId?: string | undefined },
): string[] {
  if (!scope.projectId) return [];
  return rows
    .filter((row) => row.app_key === scope.appKey && row.project_id === scope.projectId
      && (row.owner_user_id === "" || (Boolean(scope.userId) && row.owner_user_id === scope.userId)))
    .map((row) => row.level);
}

/** The single level a matrix cell shows: the stored row, or today's default when none exists. */
export function effectiveBotAppLevel(
  rows: readonly BotAppGrantRow[],
  cell: { appKey: string; projectId: string; ownerUserId: string },
): BotAppGrantLevel {
  const row = rows.find((r) => r.app_key === cell.appKey && r.project_id === cell.projectId && r.owner_user_id === cell.ownerUserId);
  return row && isBotAppGrantLevel(row.level) ? row.level : DEFAULT_BOT_APP_GRANT_LEVEL;
}

/**
 * Who may change a cell. A personal connection's grants belong to its owner alone (admins cannot
 * restrict or open someone else's personal account). Business connections need Space owner/admin.
 */
export function canEditBotAppGrant(input: { personal: boolean; callerRole: "viewer" | "member" | "admin" | "owner" }): boolean {
  if (input.personal) return input.callerRole !== "viewer";
  return input.callerRole === "admin" || input.callerRole === "owner";
}
