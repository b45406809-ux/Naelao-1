/**
 * Spec Part 32 (P32.04-P32.06): the one ledger of a Deep Solve tree. It is kept by the root Durable Object, its only
 * writer. Money is integer micro-USD. Every method is synchronous SQL with no await, so inside a Durable Object each
 * one is atomic. The account's own admission (usage windows, extra credits) is a separate, additional check.
 */
import {
  DEEP_SOLVE_FINISHING_PERCENT, DEEP_SOLVE_LINE_PERCENT, DEEP_SOLVE_MAX_CHILDREN, DEEP_SOLVE_MIN_ALLOTMENT_MICROS, type DeepSolveSize,
} from "@naelao/billing-core";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
interface SqlLike { exec<T = any>(query: string, ...params: any[]): { toArray(): any[] } }

export type NodeState = "waiting" | "working" | "needs_you" | "done" | "failed" | "stopped";
const CLOSED: ReadonlySet<NodeState> = new Set(["done", "failed", "stopped"]);

export interface TreeNode {
  id: string; parentId: string | null; level: number; goal: string; state: NodeState;
  allotMicros: number; spentMicros: number; heldMicros: number;
}

export type Refusal =
  | "unknown_tree" | "unknown_node" | "node_closed" | "tree_stopped" | "time_limit"
  | "budget" | "allotment" | "allotment_too_small" | "depth" | "children" | "workers_per_run"
  | "workers_winding_down" | "duplicate_goal";
export type Result<T extends object = object> = ({ ok: true } & T) | { ok: false; reason: Refusal };

interface TreeRow { tree_id: string; budget_micros: number; stopped: number; started_at: number; size_json: string }
interface NodeRow { node_id: string; parent_id: string | null; level: number; goal: string; state: NodeState; allot_micros: number }

export const ROOT = "root";

export function ensureDeepSolveSchema(sql: SqlLike): void {
  sql.exec(`CREATE TABLE IF NOT EXISTS deep_trees (
    tree_id TEXT PRIMARY KEY, budget_micros INTEGER NOT NULL, stopped INTEGER NOT NULL DEFAULT 0,
    started_at INTEGER NOT NULL, size_json TEXT NOT NULL)`);
  sql.exec(`CREATE TABLE IF NOT EXISTS deep_nodes (
    tree_id TEXT NOT NULL, node_id TEXT NOT NULL, parent_id TEXT, level INTEGER NOT NULL, goal TEXT NOT NULL,
    goal_key TEXT NOT NULL, state TEXT NOT NULL, allot_micros INTEGER NOT NULL, PRIMARY KEY (tree_id, node_id))`);
  sql.exec(`CREATE TABLE IF NOT EXISTS deep_holds (
    tree_id TEXT NOT NULL, hold_id TEXT NOT NULL, node_id TEXT NOT NULL, estimate_micros INTEGER NOT NULL,
    actual_micros INTEGER, PRIMARY KEY (tree_id, hold_id))`);
}

function amount(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error("deep_solve_amount_invalid");
  return value;
}

const goalKey = (goal: string) => goal.trim().toLowerCase().replace(/\s+/g, " ");

export function startTree(sql: SqlLike, input: { treeId: string; goal: string; budgetMicros: number; size: DeepSolveSize; now?: number }): void {
  if (amount(input.budgetMicros) < DEEP_SOLVE_MIN_ALLOTMENT_MICROS) throw new Error("deep_solve_budget_too_small");
  if (sql.exec("SELECT 1 AS x FROM deep_trees WHERE tree_id=?", input.treeId).toArray().length) return;
  sql.exec("INSERT INTO deep_trees(tree_id,budget_micros,started_at,size_json) VALUES(?,?,?,?)",
    input.treeId, input.budgetMicros, input.now ?? Date.now(), JSON.stringify(input.size));
  sql.exec("INSERT INTO deep_nodes(tree_id,node_id,parent_id,level,goal,goal_key,state,allot_micros) VALUES(?,?,NULL,0,?,?,'working',?)",
    input.treeId, ROOT, input.goal, goalKey(input.goal), input.budgetMicros);
}

interface Tree { row: TreeRow; size: DeepSolveSize; nodes: Map<string, NodeRow>; own: Map<string, { spent: number; held: number }> }

function load(sql: SqlLike, treeId: string): Tree | null {
  const row = sql.exec("SELECT * FROM deep_trees WHERE tree_id=?", treeId).toArray()[0] as TreeRow | undefined;
  if (!row) return null;
  const nodes = new Map((sql.exec("SELECT node_id,parent_id,level,goal,state,allot_micros FROM deep_nodes WHERE tree_id=? ORDER BY rowid", treeId).toArray() as NodeRow[])
    .map(node => [node.node_id, node]));
  const own = new Map((sql.exec(`SELECT node_id, COALESCE(SUM(actual_micros),0) AS spent,
      COALESCE(SUM(CASE WHEN actual_micros IS NULL THEN estimate_micros END),0) AS held
      FROM deep_holds WHERE tree_id=? GROUP BY node_id`, treeId).toArray() as Array<{ node_id: string; spent: number; held: number }>)
    .map(item => [item.node_id, { spent: Number(item.spent), held: Number(item.held) }]));
  return { row, size: JSON.parse(row.size_json) as DeepSolveSize, nodes, own };
}

const reserve = (budget: number) => Math.ceil(budget * DEEP_SOLVE_FINISHING_PERCENT / 100);

function totalUsed(tree: Tree): number {
  let total = 0;
  for (const { spent, held } of tree.own.values()) total += spent + held;
  return total;
}

/** What a node has used or given away. An open child keeps its whole allotment; a closed one only what it used. */
function consumed(tree: Tree, nodeId: string): number {
  const own = tree.own.get(nodeId);
  let total = (own?.spent ?? 0) + (own?.held ?? 0);
  for (const child of tree.nodes.values()) {
    if (child.parent_id !== nodeId) continue;
    const used = consumed(tree, child.node_id);
    total += CLOSED.has(child.state) ? used : Math.max(child.allot_micros, used);
  }
  return total;
}

function open(tree: Tree | null, nodeId: string, now: number): Result<{ tree: Tree; node: NodeRow }> {
  if (!tree) return { ok: false, reason: "unknown_tree" };
  if (tree.row.stopped) return { ok: false, reason: "tree_stopped" };
  if (now - tree.row.started_at >= tree.size.maxMs) return { ok: false, reason: "time_limit" };
  const node = tree.nodes.get(nodeId);
  if (!node) return { ok: false, reason: "unknown_node" };
  if (CLOSED.has(node.state)) return { ok: false, reason: "node_closed" };
  return { ok: true, tree, node };
}

/** What one more child of this node may be given now: an equal share of what is free among those still to start,
 *  and on the planner's own children no more than the line cap. Never less than one useful worker if that much is free. */
export function childRoomMicros(sql: SqlLike, input: { treeId: string; parentId: string; among: number; now?: number }): number {
  const found = open(load(sql, input.treeId), input.parentId, input.now ?? Date.now());
  if (!found.ok) return 0;
  const { tree, node } = found;
  const budget = tree.row.budget_micros, isRoot = node.node_id === ROOT;
  const free = Math.max(0, node.allot_micros - consumed(tree, node.node_id) - (isRoot ? reserve(budget) : 0));
  const share = Math.max(Math.min(free, DEEP_SOLVE_MIN_ALLOTMENT_MICROS), Math.floor(free / Math.max(1, input.among)));
  return isRoot ? Math.min(share, Math.floor((budget - reserve(budget)) * DEEP_SOLVE_LINE_PERCENT / 100)) : share;
}

/** P32.05: start a child worker with part of what the parent has not given away. A repeat of the same ID is a no-op. */
export function spawnNode(sql: SqlLike, input: { treeId: string; parentId: string; nodeId: string; goal: string; allotMicros: number; now?: number }): Result {
  const allot = amount(input.allotMicros);
  const loaded = load(sql, input.treeId);
  const known = loaded?.nodes.get(input.nodeId);
  if (known) return known.parent_id === input.parentId ? { ok: true } : { ok: false, reason: "unknown_node" };
  const found = open(loaded, input.parentId, input.now ?? Date.now());
  if (!found.ok) return found;
  const { tree, node: parent } = found;
  const budget = tree.row.budget_micros, working = budget - reserve(budget);
  if (totalUsed(tree) * 10 >= working * 8) return { ok: false, reason: "workers_winding_down" };
  const level = parent.level + 1;
  if (level > tree.size.levels) return { ok: false, reason: "depth" };
  const all = [...tree.nodes.values()];
  if (all.filter(node => node.parent_id === parent.node_id).length >= DEEP_SOLVE_MAX_CHILDREN) return { ok: false, reason: "children" };
  if (all.length - 1 >= tree.size.perRun) return { ok: false, reason: "workers_per_run" };
  const key = goalKey(input.goal);
  if (sql.exec("SELECT 1 AS x FROM deep_nodes WHERE tree_id=? AND goal_key=? AND state<>'failed'", input.treeId, key).toArray().length) {
    return { ok: false, reason: "duplicate_goal" };
  }
  if (allot < DEEP_SOLVE_MIN_ALLOTMENT_MICROS) return { ok: false, reason: "allotment_too_small" };
  const available = parent.allot_micros - consumed(tree, parent.node_id) - (parent.node_id === ROOT ? reserve(budget) : 0);
  if (allot > available) return { ok: false, reason: "allotment" };
  // P32.14: children of a line draw from its first node, so capping that node caps the line.
  if (parent.node_id === ROOT && allot > Math.floor(working * DEEP_SOLVE_LINE_PERCENT / 100)) return { ok: false, reason: "allotment" };
  sql.exec("INSERT INTO deep_nodes(tree_id,node_id,parent_id,level,goal,goal_key,state,allot_micros) VALUES(?,?,?,?,?,?,'waiting',?)",
    input.treeId, input.nodeId, parent.node_id, level, input.goal, key, allot);
  return { ok: true };
}

/**
 * P32.04: hold the estimate before any charge. `finishing` lets the planner, and only the planner, spend the reserve
 * on its final answer. The estimate must be an upper bound; a repeat of a hold ID is admitted without holding twice.
 */
export function holdCharge(sql: SqlLike, input: { treeId: string; nodeId: string; holdId: string; estimateMicros: number; finishing?: boolean; now?: number }): Result {
  const estimate = amount(input.estimateMicros);
  const found = open(load(sql, input.treeId), input.nodeId, input.now ?? Date.now());
  if (!found.ok) return found;
  const { tree, node } = found;
  const previous = sql.exec("SELECT node_id,actual_micros FROM deep_holds WHERE tree_id=? AND hold_id=?", input.treeId, input.holdId).toArray()[0] as
    { node_id: string; actual_micros: number | null } | undefined;
  // A settled ID cannot admit a second charge.
  if (previous) return previous.node_id === node.node_id && previous.actual_micros === null ? { ok: true } : { ok: false, reason: "budget" };
  const budget = tree.row.budget_micros;
  const kept = node.node_id === ROOT && input.finishing ? 0 : reserve(budget);
  if (totalUsed(tree) + estimate > budget - kept) return { ok: false, reason: "budget" };
  // A worker's own allotment already excludes the reserve; only the planner has to leave it aside.
  const own = node.allot_micros - consumed(tree, node.node_id) - (node.node_id === ROOT ? kept : 0);
  if (estimate > own) return { ok: false, reason: "allotment" };
  sql.exec("INSERT INTO deep_holds(tree_id,hold_id,node_id,estimate_micros) VALUES(?,?,?,?)", input.treeId, input.holdId, node.node_id, estimate);
  return { ok: true };
}

/** The largest estimate `holdCharge` would admit for this node now. */
export function availableMicros(sql: SqlLike, input: { treeId: string; nodeId: string; finishing?: boolean; now?: number }): number {
  const found = open(load(sql, input.treeId), input.nodeId, input.now ?? Date.now());
  if (!found.ok) return 0;
  const { tree, node } = found;
  const kept = node.node_id === ROOT && input.finishing ? 0 : reserve(tree.row.budget_micros);
  return Math.max(0, Math.min(tree.row.budget_micros - kept - totalUsed(tree),
    node.allot_micros - consumed(tree, node.node_id) - (node.node_id === ROOT ? kept : 0)));
}

/** Settle a hold with the real cost, once. Allowed after a stop or the time limit: the charge already happened. */
export function settleCharge(sql: SqlLike, input: { treeId: string; holdId: string; actualMicros: number }): boolean {
  const actual = amount(input.actualMicros);
  if (!sql.exec("SELECT 1 AS x FROM deep_holds WHERE tree_id=? AND hold_id=? AND actual_micros IS NULL", input.treeId, input.holdId).toArray().length) return false;
  sql.exec("UPDATE deep_holds SET actual_micros=? WHERE tree_id=? AND hold_id=?", actual, input.treeId, input.holdId);
  return true;
}

/**
 * P32.03: move a node between working, waiting and needs_you. Only `working` workers fill an "at once" place, so a
 * parent waiting for its children cannot stall them. `{ ok: true, started: false }` means no place is free yet.
 */
export function setNodeState(sql: SqlLike, input: { treeId: string; nodeId: string; state: "working" | "waiting" | "needs_you"; now?: number }): Result<{ started: boolean }> {
  const found = open(load(sql, input.treeId), input.nodeId, input.now ?? Date.now());
  if (!found.ok) return found;
  const { tree, node } = found;
  if (input.state === "working" && node.state !== "working" && node.node_id !== ROOT) {
    const busy = [...tree.nodes.values()].filter(other => other.node_id !== ROOT && other.state === "working").length;
    if (busy >= tree.size.atOnce) return { ok: true, started: false };
  }
  sql.exec("UPDATE deep_nodes SET state=? WHERE tree_id=? AND node_id=?", input.state, input.treeId, node.node_id);
  return { ok: true, started: input.state === "working" };
}

/** Finish a node and everything still open below it. What it did not use returns to its parent. */
export function closeNode(sql: SqlLike, input: { treeId: string; nodeId: string; state: "done" | "failed" | "stopped" }): void {
  const tree = load(sql, input.treeId);
  const node = tree?.nodes.get(input.nodeId);
  if (!tree || !node || CLOSED.has(node.state)) return;
  for (const child of tree.nodes.values()) {
    if (child.parent_id === node.node_id) closeNode(sql, { treeId: input.treeId, nodeId: child.node_id, state: "stopped" });
  }
  sql.exec("UPDATE deep_nodes SET state=? WHERE tree_id=? AND node_id=?", input.state, input.treeId, node.node_id);
}

/** The person pressed Stop. Nothing new is admitted; open holds still settle. */
export function stopTree(sql: SqlLike, treeId: string): void {
  closeNode(sql, { treeId, nodeId: ROOT, state: "stopped" });
  sql.exec("UPDATE deep_trees SET stopped=1 WHERE tree_id=?", treeId);
}

/** Only the person adds budget, so this is never exposed to a planner or worker. It can only go up. */
export function addBudget(sql: SqlLike, input: { treeId: string; budgetMicros: number }): boolean {
  const budget = amount(input.budgetMicros);
  const tree = load(sql, input.treeId);
  if (!tree || tree.row.stopped || budget <= tree.row.budget_micros) return false;
  sql.exec("UPDATE deep_trees SET budget_micros=? WHERE tree_id=?", budget, input.treeId);
  sql.exec("UPDATE deep_nodes SET allot_micros=? WHERE tree_id=? AND node_id=?", budget, input.treeId, ROOT);
  return true;
}

export interface TreeView {
  budgetMicros: number; usedMicros: number; stopped: boolean; nodes: TreeNode[];
}

/** The whole tree, for the live view (P32.11) and for a reconnect. */
export function readTree(sql: SqlLike, treeId: string): TreeView | null {
  const tree = load(sql, treeId);
  if (!tree) return null;
  return {
    budgetMicros: tree.row.budget_micros, usedMicros: totalUsed(tree), stopped: Boolean(tree.row.stopped),
    nodes: [...tree.nodes.values()].map(node => ({
      id: node.node_id, parentId: node.parent_id, level: node.level, goal: node.goal, state: node.state, allotMicros: node.allot_micros,
      spentMicros: tree.own.get(node.node_id)?.spent ?? 0, heldMicros: tree.own.get(node.node_id)?.held ?? 0,
    })),
  };
}
