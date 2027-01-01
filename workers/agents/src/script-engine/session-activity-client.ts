import { upgradeInternalRequest } from "@naelao/http";
// D07.P15.d.1: the agent side of the project activity board. Writes this session's row through the Spaces
// worker's internal route. Best-effort: the board is an aid, so a failed write never fails or delays a run.
import { traced } from "@naelao/tracing";
import { changedPathsFromTrace } from "./run-digest.js";
import type { TraceStep } from "./types.js";
import type { NoticeRow } from "./session-notifications.js";

export type BoardRowKind = "chat" | "heartbeat" | "schedule";

/** What woke the run decides the row's kind. Anything that is not a person's chat or a scheduled job is a heartbeat-style wake. */
export function boardKindForTrigger(trigger: unknown): BoardRowKind {
  if (trigger === undefined || trigger === null || trigger === "" || trigger === "chat" || trigger === "parked_continuation") return "chat";
  if (trigger === "scheduled_job") return "schedule";
  return "heartbeat";
}

export interface BoardWriteOptions {
  spacesWorker: Fetcher;
  platformSecret: string;
  mintInternalToken: (secret: string, tenantId: string) => Promise<string>;
  spaceId: string;
  tenantId: string;
  /** The project, or the bot's own id when the bot has no project. */
  boardKey: string;
  sessionId: string;
  userId?: string | undefined;
  /** The acting person's role rank, read at call time (it can be narrowed after the run starts). */
  roleRank?: (() => number) | undefined;
  trigger?: unknown;
  goal: string;
  branch?: string | undefined;
}

export interface BoardState {
  state: "running" | "parked" | "finished";
  pendingItems?: number;
  trace?: TraceStep[];
  canonicalRevisionSeen?: number | null;
}

/** The body the Space DO route expects. A person's chat is private until the project says otherwise. */
export function boardBody(opts: BoardWriteOptions, state: BoardState): Record<string, unknown> | null {
  const kind = boardKindForTrigger(opts.trigger);
  if (kind === "chat" && !opts.userId) return null; // an ownerless chat row is refused by the board
  return {
    session_id: opts.sessionId, kind, owner_user_id: kind === "chat" ? opts.userId : null,
    visibility: kind === "chat" ? "private" : "project",
    // The line is for every member; a schedule's goal is its maker's own instruction, so only its kind is shown.
    goal_line: kind === "schedule" ? "A scheduled task" : opts.goal, state: state.state, pending_items: state.pendingItems ?? 0,
    ...(opts.branch ? { branch: opts.branch } : {}),
    touched_paths: state.trace ? changedPathsFromTrace(state.trace) : [],
    ...(state.canonicalRevisionSeen !== undefined && state.canonicalRevisionSeen !== null ? { canonical_revision_seen: state.canonicalRevisionSeen } : {}),
  };
}

export async function writeSessionActivity(opts: BoardWriteOptions, state: BoardState): Promise<boolean> {
  const body = boardBody(opts, state);
  if (!body) return false;
  try {
    const token = await opts.mintInternalToken(opts.platformSecret, opts.tenantId);
    const response = await traced(opts.spacesWorker).fetch(await upgradeInternalRequest(new Request(
      `http://spaces-worker/spaces/${encodeURIComponent(opts.spaceId)}/projects/${encodeURIComponent(opts.boardKey)}/session-activity?role_rank=${opts.roleRank?.() ?? 0}`,
      { method: "PUT", headers: { "content-type": "application/json", "x-naelao-tenant-id": opts.tenantId, "x-naelao-internal-token": token },
        body: JSON.stringify(body) }), opts.platformSecret));
    await response.body?.cancel().catch(() => undefined);
    return response.ok;
  } catch { return false; }
}

/** A running row is rewritten at least this often while steps complete, so a long run is never shown as stalled. */
export const BOARD_HEARTBEAT_MS = 60_000;

/**
 * One run's board writes, in order. A completed step writes only when the touched files changed or the last write
 * is a heartbeat old, so writes stay at most one per step and usually far fewer. Writes are chained and nothing is
 * accepted after `finish`, so a late "running" can never land on top of the run's final row.
 */
export function createBoardRun(opts: BoardWriteOptions, deps: { write?: typeof writeSessionActivity; now?: () => number } = {}) {
  const write = deps.write ?? writeSessionActivity;
  const now = deps.now ?? Date.now;
  const steps: TraceStep[] = [];
  let paths = "";
  let lastWrite = 0;
  let finished = false;
  let chain: Promise<unknown> = Promise.resolve();
  const queue = (state: BoardState): Promise<unknown> => {
    lastWrite = now();
    chain = chain.then(() => write(opts, state)).catch(() => false);
    return chain;
  };
  return {
    start: (): Promise<unknown> => queue({ state: "running" }),
    /** A live checkpoint. In-flight ones (no `ok` yet) are ignored. Returns the write it queued, if any. */
    step(checkpoint: Omit<TraceStep, "seq" | "ts">): Promise<unknown> | undefined {
      if (finished || checkpoint.ok === undefined) return undefined;
      steps.push(checkpoint as TraceStep);
      const next = changedPathsFromTrace(steps).join("\n");
      if (next === paths && now() - lastWrite < BOARD_HEARTBEAT_MS) return undefined;
      paths = next;
      return queue({ state: "running", trace: steps.slice() });
    },
    /** The run's last write; `trace` is the loop's own when it has one, else the steps seen live. */
    finish(state: BoardState): Promise<unknown> {
      finished = true;
      return queue({ ...state, trace: state.trace ?? steps.slice() });
    },
  };
}

/** The board rows this viewer may see, or null when the board cannot be read (a run then proceeds without a notice). */
export async function readSessionBoard(opts: BoardWriteOptions): Promise<NoticeRow[] | null> {
  if (!opts.userId) return null;
  try {
    const token = await opts.mintInternalToken(opts.platformSecret, opts.tenantId);
    const response = await traced(opts.spacesWorker).fetch(await upgradeInternalRequest(new Request(
      `http://spaces-worker/spaces/${encodeURIComponent(opts.spaceId)}/projects/${encodeURIComponent(opts.boardKey)}/session-activity?viewer_id=${encodeURIComponent(opts.userId)}&role_rank=${opts.roleRank?.() ?? 0}`,
      { method: "GET", headers: { "x-naelao-tenant-id": opts.tenantId, "x-naelao-internal-token": token } }), opts.platformSecret));
    if (!response.ok) { await response.body?.cancel().catch(() => undefined); return null; }
    const body = await response.json<{ rows?: NoticeRow[] }>().catch(() => null);
    return Array.isArray(body?.rows) ? body!.rows!.slice(0, 100) : null;
  } catch { return null; }
}

/** The notice with its changing "N min ago" removed, so a run is told again only when something real changed. */
export function noticeSignature(text: string): string {
  return text.replace(/\(\d+ min ago/g, "(");
}

