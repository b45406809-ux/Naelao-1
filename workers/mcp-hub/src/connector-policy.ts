export type ConnectorScope = "space_shared" | "project_bound" | "user_personal";

/** Named scopes for tools whose grant is known. Keys are lowercase; lookup lowercases the name. */
export const REQUIRED_TOOL_SCOPES: Readonly<Record<string, readonly string[]>> = Object.freeze({
  send_email: ["email.send"],
  gmail_send_email: ["email.send"],
  delete_email: ["email.modify"],
  create_calendar_event: ["calendar.events.write"],
  update_calendar_event: ["calendar.events.write"],
  delete_calendar_event: ["calendar.events.write"],
});

export type ToolClass = "read" | "write" | "destructive";
export interface ToolAnnotations { readOnlyHint?: boolean; destructiveHint?: boolean }

const READ_VERBS = new Set(["list", "get", "search", "read", "fetch", "find"]);
const WRITE_VERBS = new Set(["create", "update", "send", "post", "put", "patch", "write", "add", "insert", "modify", "move", "archive", "trash", "set", "reply", "upload", "submit", "publish", "invite", "approve", "charge", "refund", "pay", "transfer", "book", "cancel", "execute", "start", "stop"]);
const DESTRUCTIVE_VERBS = new Set(["delete", "remove", "purge", "destroy", "drop", "revoke"]);

/** Fail closed (spec D11.M6.2): MCP annotations first, then a verb check on the tool name. A tool
 * is read only when its name has a read verb and no write or destructive verb; everything else is
 * a write. */
export function classifyTool(toolName: string, annotations?: ToolAnnotations): ToolClass {
  if (annotations?.destructiveHint === true) return "destructive";
  if (annotations?.readOnlyHint === true) return "read";
  const tokens = toolName.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  if (tokens.some((t) => DESTRUCTIVE_VERBS.has(t))) return "destructive";
  if (tokens.some((t) => WRITE_VERBS.has(t))) return "write";
  if (tokens.some((t) => READ_VERBS.has(t))) return "read";
  return "write";
}

/** Scopes the caller must hold before the tool runs. An empty list means no grant is needed. */
export function requiredToolScopes(toolName: string, annotations?: ToolAnnotations): string[] {
  const named = REQUIRED_TOOL_SCOPES[toolName.toLowerCase()];
  if (named) return [...named];
  const kind = classifyTool(toolName, annotations);
  if (kind === "read") return [];
  return [kind === "destructive" ? "tool.destructive" : "tool.write"];
}

export function missingToolScopes(toolName: string, granted: readonly string[], annotations?: ToolAnnotations): string[] {
  const present = new Set(granted);
  return requiredToolScopes(toolName, annotations).filter((scope) => !present.has(scope));
}

export interface ScopedConnector {
  connectorId: string;
  scope: ConnectorScope;
  projectId?: string;
  userId?: string;
}

/** Pure form of the database resolver, used to keep background-user denial independently tested. */
export function resolveScopedConnector(
  rows: readonly ScopedConnector[],
  execution: { projectId?: string; userId?: string }
): ScopedConnector | undefined {
  return rows
    .filter((row) => row.scope === "space_shared"
      || (row.scope === "project_bound" && Boolean(execution.projectId) && row.projectId === execution.projectId)
      || (row.scope === "user_personal" && Boolean(execution.userId) && row.userId === execution.userId))
    .sort((a, b) => ({ space_shared: 1, project_bound: 2, user_personal: 3 })[b.scope]
      - ({ space_shared: 1, project_bound: 2, user_personal: 3 })[a.scope])[0];
}
