// D07.P15.d.1: the project (or bot) activity board. One row per session, replaced in place; a revision
// counter per board so readers can tell "changed since I last looked" without comparing rows. The board
// holds structured facts only: never message text, tool output or file content.
import { execute, queryAll, queryOne, type SqlStorage } from "@naelao/db";

export const SESSION_ACTIVITY_MIGRATION_SQL = `
  CREATE TABLE IF NOT EXISTS session_activity (
    board_key TEXT NOT NULL,
    session_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('chat','heartbeat','schedule')),
    owner_user_id TEXT,
    visibility TEXT NOT NULL CHECK (visibility IN ('project','private')),
    goal_line TEXT NOT NULL DEFAULT '',
    state TEXT NOT NULL CHECK (state IN ('running','parked','finished')),
    pending_items INTEGER NOT NULL DEFAULT 0,
    branch TEXT,
    touched_paths_json TEXT NOT NULL DEFAULT '[]',
    canonical_revision_seen INTEGER,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (board_key, session_id)
  );
  CREATE INDEX IF NOT EXISTS idx_session_activity_board ON session_activity(board_key, updated_at DESC);
  CREATE TABLE IF NOT EXISTS session_activity_revision (
    board_key TEXT PRIMARY KEY,
    revision INTEGER NOT NULL
  );`;

/** The reader's role rank is checked against the writer's, the same way project_fabric does (spec D07.P15.d.1). */
export const SESSION_ACTIVITY_ROLE_RANK_MIGRATION_SQL =
  `ALTER TABLE session_activity ADD COLUMN required_role_rank INTEGER NOT NULL DEFAULT 0;`;

/** 0 (viewer) to 3 (owner); anything missing or unreadable is 0. */
export function boardRoleRank(value: unknown): number {
  const n = typeof value === "string" ? Number.parseInt(value, 10) : typeof value === "number" ? Math.trunc(value) : 0;
  return Number.isFinite(n) ? Math.max(0, Math.min(3, n)) : 0;
}

export const GOAL_LINE_MAX = 120;
export const TOUCHED_PATHS_MAX = 20;
export const PATH_MAX = 200;
/** A running row untouched this long is shown as stalled. */
export const STALLED_AFTER_MS = 10 * 60_000;
/** A finished row is kept this long. */
export const FINISHED_RETENTION_MS = 24 * 60 * 60_000;
/** An unfinished row untouched this long is dropped: its run crashed, or its approval (24 h) has long expired. */
export const ABANDONED_RETENTION_MS = 2 * FINISHED_RETENTION_MS;
export const BOARD_MAX_ROWS = 100;

const SECRET_SHAPES = /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----|\bAKIA[0-9A-Z]{16}\b|\bgh[pousr]_[A-Za-z0-9]{36,}|\bxox[baprs]-[A-Za-z0-9-]{10,}|\bsk-(?:or-v1-|ant-)?[A-Za-z0-9_-]{32,}|\bnps_[A-Za-z0-9]{24,}/g;
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;

/** Single-line, bounded, secret-scrubbed text for the board. */
export function boardText(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  const clean = value.replace(SECRET_SHAPES, "[redacted]").replace(CONTROL, " ").replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

export interface SessionActivityWrite {
  sessionId: string;
  kind: "chat" | "heartbeat" | "schedule";
  ownerUserId?: string | null;
  visibility: "project" | "private";
  goalLine?: string;
  state: "running" | "parked" | "finished";
  pendingItems?: number;
  branch?: string | null;
  touchedPaths?: string[];
  canonicalRevisionSeen?: number | null;
  /** Set by the route from the writer's role, never from the body. */
  requiredRoleRank?: number;
}

export type SessionActivityParse = { ok: true; value: SessionActivityWrite } | { ok: false; error: string };

const ID = /^[A-Za-z0-9._:-]{1,160}$/;

export function parseSessionActivity(input: unknown): SessionActivityParse {
  if (!input || typeof input !== "object" || Array.isArray(input)) return { ok: false, error: "invalid_body" };
  const body = input as Record<string, unknown>;
  if (typeof body["session_id"] !== "string" || !ID.test(body["session_id"])) return { ok: false, error: "invalid_session_id" };
  if (body["kind"] !== "chat" && body["kind"] !== "heartbeat" && body["kind"] !== "schedule") return { ok: false, error: "invalid_kind" };
  if (body["visibility"] !== "project" && body["visibility"] !== "private") return { ok: false, error: "invalid_visibility" };
  if (body["state"] !== "running" && body["state"] !== "parked" && body["state"] !== "finished") return { ok: false, error: "invalid_state" };
  const owner = body["owner_user_id"];
  if (owner !== undefined && owner !== null && (typeof owner !== "string" || !ID.test(owner))) return { ok: false, error: "invalid_owner" };
  // A person's own chat is never published as project-visible by accident: heartbeats and schedules have no owner.
  if (body["kind"] === "chat" && body["visibility"] === "project" && !owner) return { ok: false, error: "chat_requires_owner" };
  const paths = Array.isArray(body["touched_paths"]) ? body["touched_paths"].filter((p): p is string => typeof p === "string").map((p) => boardText(p, PATH_MAX)).filter(Boolean) : [];
  const pending = Number.isSafeInteger(body["pending_items"]) ? Math.max(0, Math.min(99, Number(body["pending_items"]))) : 0;
  const revision = Number.isSafeInteger(body["canonical_revision_seen"]) ? Number(body["canonical_revision_seen"]) : null;
  return { ok: true, value: {
    sessionId: body["session_id"], kind: body["kind"], ownerUserId: typeof owner === "string" ? owner : null, visibility: body["visibility"],
    goalLine: boardText(body["goal_line"], GOAL_LINE_MAX), state: body["state"], pendingItems: pending,
    branch: typeof body["branch"] === "string" ? boardText(body["branch"], 120) || null : null,
    touchedPaths: [...new Set(paths)].slice(0, TOUCHED_PATHS_MAX), canonicalRevisionSeen: revision,
  } };
}

function bumpRevision(sql: SqlStorage, boardKey: string): number {
  execute(sql, `INSERT INTO session_activity_revision (board_key, revision) VALUES (?, 1)
    ON CONFLICT(board_key) DO UPDATE SET revision = revision + 1`, boardKey);
  return queryOne<{ revision: number }>(sql, "SELECT revision FROM session_activity_revision WHERE board_key = ?", boardKey)?.revision ?? 1;
}

/** Replace the session's row in place and bump the board revision only when something changed. */
export function upsertSessionActivity(sql: SqlStorage, boardKey: string, write: SessionActivityWrite, now: number): { revision: number; changed: boolean } {
  const existing = queryOne<{ owner_user_id: string | null; visibility: string; kind: string; goal_line: string; state: string; pending_items: number;
    branch: string | null; touched_paths_json: string; canonical_revision_seen: number | null; required_role_rank: number }>(sql,
    "SELECT * FROM session_activity WHERE board_key = ? AND session_id = ?", boardKey, write.sessionId);
  const paths = JSON.stringify(write.touchedPaths ?? []);
  const rank = boardRoleRank(write.requiredRoleRank);
  const same = existing && existing.required_role_rank === rank && existing.owner_user_id === (write.ownerUserId ?? null) && existing.visibility === write.visibility && existing.kind === write.kind
    && existing.goal_line === (write.goalLine ?? "") && existing.state === write.state && existing.pending_items === (write.pendingItems ?? 0)
    && existing.branch === (write.branch ?? null) && existing.touched_paths_json === paths
    && existing.canonical_revision_seen === (write.canonicalRevisionSeen ?? null);
  execute(sql, `INSERT INTO session_activity (board_key, session_id, kind, owner_user_id, visibility, goal_line, state, pending_items, branch, touched_paths_json, canonical_revision_seen, updated_at, required_role_rank)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(board_key, session_id) DO UPDATE SET kind=excluded.kind, owner_user_id=excluded.owner_user_id, visibility=excluded.visibility,
      goal_line=excluded.goal_line, state=excluded.state, pending_items=excluded.pending_items, branch=excluded.branch,
      touched_paths_json=excluded.touched_paths_json, canonical_revision_seen=excluded.canonical_revision_seen, updated_at=excluded.updated_at, required_role_rank=excluded.required_role_rank`,
    boardKey, write.sessionId, write.kind, write.ownerUserId ?? null, write.visibility, write.goalLine ?? "", write.state, write.pendingItems ?? 0,
    write.branch ?? null, paths, write.canonicalRevisionSeen ?? null, now, rank);
  if (same) return { revision: queryOne<{ revision: number }>(sql, "SELECT revision FROM session_activity_revision WHERE board_key = ?", boardKey)?.revision ?? 0, changed: false };
  return { revision: bumpRevision(sql, boardKey), changed: true };
}

export function deleteSessionActivity(sql: SqlStorage, boardKey: string, sessionId: string): { revision: number; removed: boolean } {
  const before = queryOne<{ n: number }>(sql, "SELECT COUNT(*) AS n FROM session_activity WHERE board_key = ? AND session_id = ?", boardKey, sessionId)?.n ?? 0;
  if (!before) return { revision: queryOne<{ revision: number }>(sql, "SELECT revision FROM session_activity_revision WHERE board_key = ?", boardKey)?.revision ?? 0, removed: false };
  execute(sql, "DELETE FROM session_activity WHERE board_key = ? AND session_id = ?", boardKey, sessionId);
  return { revision: bumpRevision(sql, boardKey), removed: true };
}

/** A session with one of these statuses is over for good, so it leaves every board at once. */
export const SESSION_ENDED_STATUSES = new Set(["deleted", "archived", "closed", "ended"]);

/** Remove one session's row from every board it is on (a session is normally on one). Returns boards changed. */
export function deleteSessionActivityEverywhere(sql: SqlStorage, sessionId: string): number {
  const boards = queryAll<{ board_key: string }>(sql, "SELECT board_key FROM session_activity WHERE session_id = ?", sessionId);
  for (const { board_key } of boards) deleteSessionActivity(sql, board_key, sessionId);
  return boards.length;
}

/** Remove every row a person owns, on every board (account erasure). Returns rows removed. */
export function deleteSessionActivityForOwner(sql: SqlStorage, userId: string): number {
  const rows = queryAll<{ board_key: string; session_id: string }>(sql, "SELECT board_key, session_id FROM session_activity WHERE owner_user_id = ?", userId);
  for (const row of rows) deleteSessionActivity(sql, row.board_key, row.session_id);
  return rows.length;
}

/** Empty one board (its project or bot was archived or deleted). Returns rows removed. */
export function clearSessionActivityBoard(sql: SqlStorage, boardKey: string): number {
  const n = queryOne<{ n: number }>(sql, "SELECT COUNT(*) AS n FROM session_activity WHERE board_key = ?", boardKey)?.n ?? 0;
  if (!n) return 0;
  execute(sql, "DELETE FROM session_activity WHERE board_key = ?", boardKey);
  bumpRevision(sql, boardKey);
  return n;
}

/** Drop finished rows past retention, and abandoned unfinished ones. Returns the number removed; bumps the revision once if any went. */
export function pruneSessionActivity(sql: SqlStorage, boardKey: string, now: number): number {
  const stale = queryAll<{ session_id: string }>(sql, "SELECT session_id FROM session_activity WHERE board_key = ? AND ((state = 'finished' AND updated_at < ?) OR updated_at < ?)", boardKey, now - FINISHED_RETENTION_MS, now - ABANDONED_RETENTION_MS);
  if (!stale.length) return 0;
  execute(sql, "DELETE FROM session_activity WHERE board_key = ? AND ((state = 'finished' AND updated_at < ?) OR updated_at < ?)", boardKey, now - FINISHED_RETENTION_MS, now - ABANDONED_RETENTION_MS);
  bumpRevision(sql, boardKey);
  return stale.length;
}

export interface BoardViewer { userId: string; /** Whether the project's policy lets other people's private chats show as "busy". */ allowPresence: boolean;
  /** The reader's role rank; absent means the lowest. */ roleRank?: number }

export interface BoardRow {
  session_id: string; kind: "chat" | "heartbeat" | "schedule"; state: "running" | "parked" | "finished" | "stalled";
  /** Absent for another person's private chat. */
  goal_line?: string; branch?: string | null; touched_paths: string[]; pending_items: number; canonical_revision_seen: number | null;
  updated_at: number; private: boolean; own: boolean; owner_user_id?: string | null;
  /** Whether the reader may also have this session's conversation summarised (`session ask`). */
  detail: boolean;
}

/** What this viewer may see, decided now (never cached in the row). */
export function listVisibleSessionActivity(sql: SqlStorage, boardKey: string, viewer: BoardViewer, now: number): { revision: number; rows: BoardRow[] } {
  pruneSessionActivity(sql, boardKey, now);
  const revision = queryOne<{ revision: number }>(sql, "SELECT revision FROM session_activity_revision WHERE board_key = ?", boardKey)?.revision ?? 0;
  const rows = queryAll<{ session_id: string; kind: BoardRow["kind"]; owner_user_id: string | null; visibility: string; goal_line: string; state: "running" | "parked" | "finished";
    pending_items: number; branch: string | null; touched_paths_json: string; canonical_revision_seen: number | null; updated_at: number; required_role_rank: number }>(sql,
    // P15.d.1: a heartbeat or schedule line is for every member of the project; the role rank gates chat rows,
    // and (through `detail`) what a lower role may learn beyond the line itself.
    "SELECT * FROM session_activity WHERE board_key = ? AND (required_role_rank <= ? OR owner_user_id = ? OR kind != 'chat') ORDER BY updated_at DESC LIMIT ?",
    boardKey, boardRoleRank(viewer.roleRank), viewer.userId, BOARD_MAX_ROWS);
  const out: BoardRow[] = [];
  for (const row of rows) {
    const own = row.owner_user_id !== null && row.owner_user_id === viewer.userId;
    const hidden = row.visibility === "private" && !own;
    if (hidden && !viewer.allowPresence) continue;
    const state = row.state === "running" && now - row.updated_at > STALLED_AFTER_MS ? "stalled" : row.state;
    let paths: string[] = [];
    try { const parsed = JSON.parse(row.touched_paths_json); if (Array.isArray(parsed)) paths = parsed.filter((p): p is string => typeof p === "string"); } catch { paths = []; }
    out.push({ session_id: row.session_id, kind: row.kind, state, touched_paths: paths, pending_items: row.pending_items,
      canonical_revision_seen: row.canonical_revision_seen, updated_at: row.updated_at, private: row.visibility === "private", own,
      detail: !hidden && (own || row.required_role_rank <= boardRoleRank(viewer.roleRank)),
      ...(hidden ? {} : { goal_line: row.goal_line, branch: row.branch, owner_user_id: row.owner_user_id }) });
  }
  return { revision, rows: out };
}
