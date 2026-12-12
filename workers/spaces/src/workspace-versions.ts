// Files versioning, read side (docs/specs/naelao-files-versioning-spec.md §3.1).
// The route is a thin wrapper: access and membership are checked by the caller (the same checks as
// GET workspace/files). This module validates the query, gates on the feature flag and maps the
// coordinator's "no canonical workspace" answer to a stable error for legacy projects.

export interface WorkspaceHistoryQuery {
  branch: string;
  path: string;
  afterRevision?: number;
  limit: number;
}

export type WorkspaceHistoryParse =
  | { ok: true; query: WorkspaceHistoryQuery }
  | { ok: false; status: 400; error_code: string };

const BRANCH = /^[A-Za-z0-9][A-Za-z0-9._\/-]{0,127}$/;
const MAX_PATH_LENGTH = 1024;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;

/** Parses the query string of GET workspace/history. `path` is required: the coordinator keys history per file. */
export function parseWorkspaceHistoryQuery(params: URLSearchParams): WorkspaceHistoryParse {
  const branch = params.get("branch") ?? "main";
  if (!BRANCH.test(branch) || branch.includes("..")) return { ok: false, status: 400, error_code: "invalid_history_query" };
  const path = params.get("path") ?? "";
  if (!path || path.length > MAX_PATH_LENGTH || path.includes("\0") || path.charAt(0) === "/" || path.split("/").includes("..")) {
    return { ok: false, status: 400, error_code: "invalid_history_query" };
  }
  let afterRevision: number | undefined;
  const after = params.get("afterRevision");
  if (after !== null) {
    afterRevision = Number(after);
    if (!Number.isSafeInteger(afterRevision) || afterRevision < 0) return { ok: false, status: 400, error_code: "invalid_history_cursor" };
  }
  const rawLimit = params.get("limit");
  const limit = rawLimit === null ? DEFAULT_LIMIT : Number(rawLimit);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_LIMIT) return { ok: false, status: 400, error_code: "invalid_history_query" };
  return { ok: true, query: { branch, path, ...(afterRevision !== undefined ? { afterRevision } : {}), limit } };
}

export interface WorkspaceHistoryDeps {
  /** WORKSPACE_VERSIONS_ENABLED === "true". Off by default in every environment (spec §5). */
  enabled: boolean;
  /** Calls the internal history route on the agents worker with the scope and the minted token. */
  fetchHistory: (body: { branch: string; path: string; afterRevision?: number; limit: number }) => Promise<Response>;
}

/**
 * Serves one file's revision history. Returns:
 * - 404 `workspace_versions_disabled` when the flag is off (no hint about the project's state);
 * - 400 for an invalid query;
 * - 409 `workspace_versions_unavailable` when the project has no canonical workspace (legacy R2 project);
 * - the coordinator's response otherwise (its own 400s, e.g. `history_truncated`, pass through).
 */
export async function serveWorkspaceHistory(params: URLSearchParams, deps: WorkspaceHistoryDeps): Promise<Response> {
  if (!deps.enabled) return json({ error_code: "workspace_versions_disabled" }, 404);
  const parsed = parseWorkspaceHistoryQuery(params);
  if (!parsed.ok) return json({ error_code: parsed.error_code }, parsed.status);
  const upstream = await deps.fetchHistory(parsed.query);
  if (upstream.status === 404) {
    // The coordinator answers workspace_not_found until the project has a canonical head.
    return json({ error_code: "workspace_versions_unavailable" }, 409);
  }
  return new Response(upstream.body, { status: upstream.status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
}

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
}
