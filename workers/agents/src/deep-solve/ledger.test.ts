import { describe, expect, it } from "vitest";
import { deepSolveSize } from "@naelao/billing-core";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import {
  addBudget, closeNode, ensureDeepSolveSchema, holdCharge, readTree, ROOT, setNodeState, settleCharge, spawnNode, startTree, stopTree,
} from "./ledger.js";

const CREDIT = 10_000, T = "tree-1";
const size = deepSolveSize("business")!;

function tree(credits = 100, limits = size) {
  const sql = createDOStorage().sql;
  ensureDeepSolveSchema(sql);
  ensureDeepSolveSchema(sql);
  startTree(sql, { treeId: T, goal: "solve it", budgetMicros: credits * CREDIT, size: limits, now: 0 });
  return sql;
}
type Sql = ReturnType<typeof tree>;
const spawn = (sql: Sql, parentId: string, nodeId: string, credits: number, goal = nodeId) =>
  spawnNode(sql, { treeId: T, parentId, nodeId, goal, allotMicros: credits * CREDIT, now: 1 });
const hold = (sql: Sql, nodeId: string, holdId: string, credits: number, finishing = false) =>
  holdCharge(sql, { treeId: T, nodeId, holdId, estimateMicros: credits * CREDIT, finishing, now: 1 });
const settle = (sql: Sql, holdId: string, credits: number) => settleCharge(sql, { treeId: T, holdId, actualMicros: credits * CREDIT });

describe("Deep Solve sizes", () => {
  it("offers nothing on Free and more on Business than on Growth", () => {
    expect(deepSolveSize("free")).toBeNull();
    expect(deepSolveSize("growth")).toMatchObject({ atOnce: 6, perRun: 30, levels: 2 });
    expect(size).toMatchObject({ atOnce: 15, perRun: 150, levels: 3 });
    expect(deepSolveSize("enterprise")).toEqual(size);
  });
});

describe("Deep Solve tree ledger (P32.04-P32.06)", () => {
  it("never holds more than the budget, and keeps 15% for the planner's answer", () => {
    const sql = tree(100);
    const admitted = Array.from({ length: 100 }, (_, i) => hold(sql, ROOT, `h${i}`, 1)).filter(r => r.ok);
    expect(admitted).toHaveLength(85);
    const finishing = Array.from({ length: 30 }, (_, i) => hold(sql, ROOT, `f${i}`, 1, true)).filter(r => r.ok);
    expect(finishing).toHaveLength(15);
    expect(readTree(sql, T)!.usedMicros).toBe(100 * CREDIT);
  });

  it("does not let a worker draw the reserve even when it asks to finish", () => {
    const sql = tree(100);
    // P32.14: one line of attack gets at most half of the working 85.
    expect(spawn(sql, ROOT, "a", 43)).toEqual({ ok: false, reason: "allotment" });
    expect(spawn(sql, ROOT, "a", 42)).toEqual({ ok: true });
    expect(hold(sql, "a", "h", 86, true)).toEqual({ ok: false, reason: "budget" });
    expect(hold(sql, "a", "h", 42)).toEqual({ ok: true });
  });

  it("keeps each child inside its allotment and away from a sibling's share", () => {
    const sql = tree(100);
    spawn(sql, ROOT, "a", 20);
    spawn(sql, ROOT, "b", 20);
    expect(hold(sql, "a", "h1", 21)).toEqual({ ok: false, reason: "allotment" });
    spawn(sql, "a", "a1", 15);
    expect(hold(sql, "a", "h2", 6)).toEqual({ ok: false, reason: "allotment" });
    expect(hold(sql, "a1", "h3", 15)).toEqual({ ok: true });
    expect(hold(sql, "b", "h4", 20)).toEqual({ ok: true });
    // The planner cannot spend what it has given away.
    expect(hold(sql, ROOT, "h5", 46)).toEqual({ ok: false, reason: "allotment" });
    expect(hold(sql, ROOT, "h6", 45)).toEqual({ ok: true });
  });

  it("returns what a finished child did not use", () => {
    const sql = tree(100);
    spawn(sql, ROOT, "a", 42);
    spawn(sql, ROOT, "b", 42);
    expect(hold(sql, ROOT, "h", 2)).toEqual({ ok: false, reason: "allotment" });
    hold(sql, "a", "a-h", 10);
    settle(sql, "a-h", 4);
    closeNode(sql, { treeId: T, nodeId: "a", state: "done" });
    expect(hold(sql, ROOT, "h", 39)).toEqual({ ok: true });
    expect(hold(sql, "a", "late", 1)).toEqual({ ok: false, reason: "node_closed" });
  });

  it("settles once and never admits a second charge on a settled ID", () => {
    const sql = tree(100);
    expect(hold(sql, ROOT, "h", 10)).toEqual({ ok: true });
    expect(hold(sql, ROOT, "h", 10)).toEqual({ ok: true });
    expect(readTree(sql, T)!.usedMicros).toBe(10 * CREDIT);
    expect(settle(sql, "h", 3)).toBe(true);
    expect(settle(sql, "h", 3)).toBe(false);
    expect(readTree(sql, T)!.usedMicros).toBe(3 * CREDIT);
    expect(hold(sql, ROOT, "h", 10)).toEqual({ ok: false, reason: "budget" });
  });

  it("stops starting workers at 80% of the working budget", () => {
    const sql = tree(100);
    hold(sql, ROOT, "h", 67);
    expect(spawn(sql, ROOT, "a", 2)).toEqual({ ok: true });
    hold(sql, ROOT, "h2", 1);
    expect(spawn(sql, ROOT, "b", 2)).toEqual({ ok: false, reason: "workers_winding_down" });
  });

  it("refuses depth, fan-out, run size, duplicate goals and tiny allotments", () => {
    const sql = tree(1000);
    spawn(sql, ROOT, "a", 100);
    spawn(sql, "a", "b", 50);
    spawn(sql, "b", "c", 20);
    expect(spawn(sql, "c", "d", 5)).toEqual({ ok: false, reason: "depth" });
    expect(spawn(sql, ROOT, "again", 10, "  A ")).toEqual({ ok: false, reason: "duplicate_goal" });
    expect(spawn(sql, ROOT, "tiny", 1)).toEqual({ ok: false, reason: "allotment_too_small" });
    for (let i = 1; i < 6; i++) expect(spawn(sql, ROOT, `k${i}`, 2)).toEqual({ ok: true });
    expect(spawn(sql, ROOT, "k6", 2)).toEqual({ ok: false, reason: "children" });
    expect(spawn(sql, ROOT, "k1", 2)).toEqual({ ok: true }); // a retry of the same spawn

    const small = tree(1000, { ...size, perRun: 1 });
    spawn(small, ROOT, "a", 10);
    expect(spawn(small, ROOT, "b", 10)).toEqual({ ok: false, reason: "workers_per_run" });
  });

  it("finishes a 3-level tree with 2 places, because waiting parents give theirs up (P32.03)", () => {
    const sql = tree(1000, { ...size, atOnce: 2 });
    const go = (nodeId: string, state: "working" | "waiting") => setNodeState(sql, { treeId: T, nodeId, state, now: 1 });
    spawn(sql, ROOT, "a", 100);
    spawn(sql, ROOT, "b", 100);
    spawn(sql, ROOT, "x", 100);
    expect(go("a", "working")).toEqual({ ok: true, started: true });
    expect(go("b", "working")).toEqual({ ok: true, started: true });
    expect(go("x", "working")).toEqual({ ok: true, started: false });
    spawn(sql, "a", "a1", 20);
    spawn(sql, "b", "b1", 20);
    go("a", "waiting");
    go("b", "waiting");
    expect(go("a1", "working")).toEqual({ ok: true, started: true });
    expect(go("b1", "working")).toEqual({ ok: true, started: true });
    expect(go("a", "working")).toEqual({ ok: true, started: false });
  });

  it("stops the whole tree but still records charges already made", () => {
    const sql = tree(100);
    spawn(sql, ROOT, "a", 20);
    spawn(sql, "a", "a1", 10);
    hold(sql, "a1", "h", 5);
    stopTree(sql, T);
    expect(readTree(sql, T)!.nodes.map(node => node.state)).toEqual(["stopped", "stopped", "stopped"]);
    expect(hold(sql, ROOT, "x", 1, true)).toEqual({ ok: false, reason: "tree_stopped" });
    expect(settle(sql, "h", 4)).toBe(true);
    expect(addBudget(sql, { treeId: T, budgetMicros: 200 * CREDIT })).toBe(false);
  });

  it("refuses after the plan's time limit", () => {
    const sql = tree(100);
    expect(holdCharge(sql, { treeId: T, nodeId: ROOT, holdId: "h", estimateMicros: 1, now: size.maxMs })).toEqual({ ok: false, reason: "time_limit" });
  });

  it("lets the person add budget, only upwards", () => {
    const sql = tree(10);
    expect(hold(sql, ROOT, "h", 9)).toEqual({ ok: false, reason: "budget" });
    expect(addBudget(sql, { treeId: T, budgetMicros: 5 * CREDIT })).toBe(false);
    expect(addBudget(sql, { treeId: T, budgetMicros: 20 * CREDIT })).toBe(true);
    expect(hold(sql, ROOT, "h", 9)).toEqual({ ok: true });
  });
});
