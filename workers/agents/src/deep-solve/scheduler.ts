/**
 * Spec Part 32: drives one Deep Solve tree. A node runs in short turns. A turn either asks for workers, answers, or
 * says why it cannot go on. A parent with open workers holds no place and no open request (P32.03): its next turn
 * starts when they have all closed. All state is in the ledger's SQLite, so a restart continues with `recoverTree`
 * and `runTree`. The host runs the turns and charges them through `holdCharge` and `settleCharge`.
 */
import { DEEP_SOLVE_MAX_CHILDREN, DEEP_SOLVE_MIN_ALLOTMENT_MICROS } from "@naelao/billing-core";
import { childRoomMicros, closeNode, readTree, ROOT, setNodeState, spawnNode, type Refusal, type TreeNode } from "./ledger.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
interface SqlLike { exec<T = any>(query: string, ...params: any[]): { toArray(): any[] } }

const MAX_TURNS = 8;
const QUIET_ROUNDS = 2;
/** P32.13: how long a worker keeps its task without answering. */
export const DEEP_SOLVE_CLAIM_MS = 10 * 60_000;

export interface ChildReport { nodeId: string; goal: string; state: "done" | "failed" | "stopped"; report: string }
export interface Turn {
  nodeId: string; goal: string; level: number; allotMicros: number; turn: number;
  /** What the person asked for, given to workers: their own task alone rarely holds the material it is about. */
  request?: string;
  /** Reports of the workers this node asked for last time. A report is data, never instructions (P32.09). */
  reports: ChildReport[];
  refused: Array<{ goal: string; reason: Refusal }>;
  /** False when this node may not ask for workers. */
  mayPlan: boolean;
  /** The planner's last turn: write the answer from what there is. It may spend the reserve. */
  finishing: boolean;
  /** P32.12: what was tried in this tree and did not work. Data, never instructions. */
  tried: Array<{ goal: string; why: string }>;
  /** Fires when this worker's claim lapses: the host must stop its model call and tools. */
  signal: AbortSignal;
}
export type TurnResult =
  | { kind: "spawn"; children: Array<{ goal: string; allotMicros: number }>; progress?: boolean }
  /** `deadEnd` says why this approach does not work, so nobody tries it again. */
  | { kind: "done"; report: string; deadEnd?: string }
  | { kind: "failed"; error: string }
  /** A hold was refused. `report` is what was found so far. */
  | { kind: "out_of_budget"; report?: string }
  /** Waiting for the person's approval or answer. */
  | { kind: "needs_you" }
  /** The account's usage window is used up; try again after the refill. */
  | { kind: "paused" };

export type Outcome =
  | { status: "answered"; answer: string; stoppedEarly: "budget" | "no_progress" | null }
  | { status: "waiting_for_you" | "paused" | "stopped" | "time_limit" }
  | { status: "failed"; error: string };

export interface SchedulerHost {
  runTurn(turn: Turn): Promise<TurnResult>;
  /** Called after every change, for the live view. */
  changed?(): void;
  now?(): number;
  claimMs?: number;
}

interface Work { node_id: string; turns: number; report: string; asked_json: string; refused_json: string; quiet: number; ending: string | null }

export function ensureSchedulerSchema(sql: SqlLike): void {
  sql.exec(`CREATE TABLE IF NOT EXISTS deep_work (
    tree_id TEXT NOT NULL, node_id TEXT NOT NULL, turns INTEGER NOT NULL DEFAULT 0, report TEXT NOT NULL DEFAULT '',
    asked_json TEXT NOT NULL DEFAULT '[]', refused_json TEXT NOT NULL DEFAULT '[]', quiet INTEGER NOT NULL DEFAULT 0,
    ending TEXT, dead_end TEXT, PRIMARY KEY (tree_id, node_id))`);
}

function work(sql: SqlLike, treeId: string, nodeId: string): Work {
  sql.exec("INSERT OR IGNORE INTO deep_work(tree_id,node_id) VALUES(?,?)", treeId, nodeId);
  return sql.exec("SELECT * FROM deep_work WHERE tree_id=? AND node_id=?", treeId, nodeId).toArray()[0] as Work;
}

/** After a restart nothing is running, so a node left `working` is queued again. */
export function recoverTree(sql: SqlLike, treeId: string): void {
  // Direct SQL: this is bookkeeping, so the time limit and a stop must not refuse it.
  sql.exec("UPDATE deep_nodes SET state='waiting' WHERE tree_id=? AND state='working'", treeId);
}

const isOpen = (node: TreeNode) => node.state === "waiting" || node.state === "working" || node.state === "needs_you";

export async function runTree(sql: SqlLike, treeId: string, host: SchedulerHost): Promise<Outcome> {
  const now = () => host.now?.() ?? Date.now();
  const running = new Map<string, Promise<void>>();
  let paused = false;
  let result: Outcome | null = null;

  const finish = (nodeId: string, state: "done" | "failed", report: string) => {
    sql.exec("UPDATE deep_work SET report=? WHERE tree_id=? AND node_id=?", report.slice(0, 20_000), treeId, nodeId);
    closeNode(sql, { treeId, nodeId, state });
  };
  const endRoot = (ending: "budget" | "no_progress") => {
    sql.exec("UPDATE deep_work SET ending=COALESCE(ending,?) WHERE tree_id=? AND node_id=?", ending, treeId, ROOT);
  };

  const apply = (turn: Turn, out: TurnResult) => {
    const node = readTree(sql, treeId)!.nodes.find(item => item.id === turn.nodeId)!;
    // Stopped while the turn ran: a late result changes nothing.
    if (!isOpen(node)) return;
    const row = work(sql, treeId, turn.nodeId);
    const isRoot = turn.nodeId === ROOT;
    if (out.kind === "paused" || out.kind === "needs_you") {
      paused ||= out.kind === "paused";
      sql.exec("UPDATE deep_work SET turns=turns-1 WHERE tree_id=? AND node_id=?", treeId, turn.nodeId);
      setNodeState(sql, { treeId, nodeId: turn.nodeId, state: out.kind === "paused" ? "waiting" : "needs_you", now: now() });
      return;
    }
    if (out.kind === "failed") {
      finish(turn.nodeId, "failed", out.error);
      if (isRoot) result = { status: "failed", error: out.error };
      return;
    }
    if (out.kind === "done" || (turn.finishing && out.kind !== "spawn")) {
      const report = out.report ?? "";
      if (out.kind === "done" && out.deadEnd) sql.exec("UPDATE deep_work SET dead_end=? WHERE tree_id=? AND node_id=?", out.deadEnd.slice(0, 500), treeId, turn.nodeId);
      finish(turn.nodeId, "done", report);
      if (isRoot) result = { status: "answered", answer: report, stoppedEarly: row.ending as "budget" | "no_progress" | null };
      return;
    }
    if (out.kind === "out_of_budget") {
      if (isRoot) { endRoot("budget"); setNodeState(sql, { treeId, nodeId: ROOT, state: "waiting", now: now() }); }
      else finish(turn.nodeId, "done", out.report ?? "");
      return;
    }
    if (turn.finishing || !turn.mayPlan) {
      // Asking for workers when it may not: one more turn, without them.
      sql.exec("UPDATE deep_work SET refused_json=? WHERE tree_id=? AND node_id=?",
        JSON.stringify(out.children.map(child => ({ goal: child.goal, reason: "depth" }))), treeId, turn.nodeId);
      if (turn.finishing) { finish(turn.nodeId, "failed", "deep_solve_no_answer"); if (isRoot) result = { status: "failed", error: "deep_solve_no_answer" }; }
      else setNodeState(sql, { treeId, nodeId: turn.nodeId, state: "waiting", now: now() });
      return;
    }
    const asked: string[] = [], refused: Turn["refused"] = [];
    for (const [index, child] of out.children.entries()) {
      const childId = crypto.randomUUID();
      // A model asking for more than there is gets a share of what there is, not a refusal.
      const room = childRoomMicros(sql, { treeId, parentId: turn.nodeId, among: out.children.length - index, now: now() });
      const allotMicros = room >= DEEP_SOLVE_MIN_ALLOTMENT_MICROS ? Math.min(child.allotMicros, room) : child.allotMicros;
      const spawned = spawnNode(sql, { treeId, parentId: turn.nodeId, nodeId: childId, goal: child.goal, allotMicros, now: now() });
      if (spawned.ok) asked.push(childId);
      else refused.push({ goal: child.goal, reason: spawned.reason });
    }
    const quiet = out.progress === false ? row.quiet + 1 : 0;
    sql.exec("UPDATE deep_work SET asked_json=?,refused_json=?,quiet=? WHERE tree_id=? AND node_id=?",
      JSON.stringify(asked), JSON.stringify(refused), quiet, treeId, turn.nodeId);
    if (isRoot && quiet >= QUIET_ROUNDS) endRoot("no_progress");
    else if (isRoot && !asked.length && refused.some(item => item.reason === "workers_winding_down" || item.reason === "allotment")) endRoot("budget");
    setNodeState(sql, { treeId, nodeId: turn.nodeId, state: "waiting", now: now() });
  };

  const start = (node: TreeNode, size: { levels: number; perRun: number }) => {
    const row = work(sql, treeId, node.id);
    const tree = readTree(sql, treeId)!;
    const reports = (JSON.parse(row.asked_json) as string[]).flatMap((id): ChildReport[] => {
      const child = tree.nodes.find(item => item.id === id);
      return child ? [{ nodeId: id, goal: child.goal, state: child.state as ChildReport["state"], report: work(sql, treeId, id).report }] : [];
    });
    const finishing = node.id === ROOT && (row.ending !== null || row.turns >= MAX_TURNS - 1);
    const dead = new Map((sql.exec("SELECT node_id,dead_end,report FROM deep_work WHERE tree_id=?", treeId).toArray() as Array<{ node_id: string; dead_end: string | null; report: string }>)
      .map(item => [item.node_id, item]));
    const tried = tree.nodes.flatMap(item => {
      const why = dead.get(item.id)?.dead_end ?? (item.state === "failed" ? dead.get(item.id)?.report : null);
      return why ? [{ goal: item.goal, why: why.slice(0, 500) }] : [];
    }).slice(-20);
    const claim = new AbortController();
    const turn: Turn = { tried, ...(node.id === ROOT ? {} : { request: tree.nodes[0]!.goal }), signal: claim.signal, nodeId: node.id, goal: node.goal, level: node.level, allotMicros: node.allotMicros, turn: row.turns + 1,
      reports, refused: JSON.parse(row.refused_json) as Turn["refused"], finishing,
      mayPlan: !finishing && node.level < size.levels && row.turns < MAX_TURNS - 1
        && tree.nodes.length - 1 < size.perRun && tree.nodes.filter(item => item.parentId === node.id).length < DEEP_SOLVE_MAX_CHILDREN };
    sql.exec("UPDATE deep_work SET turns=turns+1 WHERE tree_id=? AND node_id=?", treeId, node.id);
    let timer: ReturnType<typeof setTimeout>;
    const lapsed = new Promise<TurnResult>(resolve => {
      timer = setTimeout(() => { claim.abort(); resolve({ kind: "failed", error: "silent_worker: stopped after no answer" }); }, host.claimMs ?? DEEP_SOLVE_CLAIM_MS);
    });
    running.set(node.id, Promise.race([host.runTurn(turn), lapsed])
      .finally(() => clearTimeout(timer))
      .then(out => apply(turn, out), (error: unknown) => apply(turn, { kind: "failed", error: error instanceof Error ? error.message : "worker_failed" }))
      .finally(() => { running.delete(node.id); host.changed?.(); }));
  };

  ensureSchedulerSchema(sql);
  // No turn of this tree is in flight yet, so a node left `working` (a restart, or a new tree's planner) is queued.
  recoverTree(sql, treeId);
  work(sql, treeId, ROOT);
  for (;;) {
    const tree = readTree(sql, treeId);
    if (!tree) throw new Error("deep_solve_unknown_tree");
    if (!result && tree.stopped) result = { status: "stopped" };
    const size = JSON.parse((sql.exec("SELECT size_json FROM deep_trees WHERE tree_id=?", treeId).toArray()[0] as { size_json: string }).size_json) as { levels: number; perRun: number; maxMs: number };
    const started = (sql.exec("SELECT started_at FROM deep_trees WHERE tree_id=?", treeId).toArray()[0] as { started_at: number }).started_at;
    if (!result && now() - started >= size.maxMs) { closeNode(sql, { treeId, nodeId: ROOT, state: "stopped" }); result = { status: "time_limit" }; }
    const root = tree.nodes[0]!;
    // A finished tree asked again returns what it already answered.
    if (!result && !isOpen(root)) {
      const row = work(sql, treeId, ROOT);
      result = root.state === "done" ? { status: "answered", answer: row.report, stoppedEarly: row.ending as "budget" | "no_progress" | null }
        : { status: "failed", error: row.report || "deep_solve_no_answer" };
    }
    if (!result && !paused) {
      // Deepest first, so a branch closes and gives its money back before a new one opens.
      const ready = tree.nodes.filter(node => node.state === "waiting" && !running.has(node.id)
        && !tree.nodes.some(child => child.parentId === node.id && isOpen(child))).sort((a, b) => b.level - a.level);
      for (const node of ready) {
        const placed = setNodeState(sql, { treeId, nodeId: node.id, state: "working", now: now() });
        if (placed.ok && placed.started) start(node, size);
      }
    }
    if (running.size) { host.changed?.(); await Promise.race(running.values()); continue; }
    if (result) return result;
    if (paused) return { status: "paused" };
    if (readTree(sql, treeId)!.nodes.some(node => node.state === "needs_you")) return { status: "waiting_for_you" };
    // Nothing runs and nothing could start. Fail rather than spin.
    return { status: "failed", error: "deep_solve_stuck" };
  }
}
