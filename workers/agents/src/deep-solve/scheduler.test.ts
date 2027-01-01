import { describe, expect, it } from "vitest";
import { deepSolveSize } from "@naelao/billing-core";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { ensureDeepSolveSchema, holdCharge, readTree, ROOT, settleCharge, setNodeState, startTree, stopTree } from "./ledger.js";
import { recoverTree, runTree, type Turn, type TurnResult } from "./scheduler.js";

const CREDIT = 10_000, T = "t";
const business = deepSolveSize("business")!;

function setup(credits = 1000, size = business) {
  const sql = createDOStorage().sql;
  ensureDeepSolveSchema(sql);
  startTree(sql, { treeId: T, goal: "solve", budgetMicros: credits * CREDIT, size, now: 0 });
  return sql;
}
/** Each turn costs one credit, charged through the ledger as the real host does. */
function host(sql: ReturnType<typeof setup>, script: (turn: Turn) => TurnResult | Promise<TurnResult>) {
  const turns: Turn[] = [];
  let busy = 0, peak = 0;
  return {
    turns, peak: () => peak,
    now: () => 1,
    async runTurn(turn: Turn): Promise<TurnResult> {
      const holdId = `${turn.nodeId}:${turn.turn}:${turns.length}`;
      turns.push(turn);
      const held = holdCharge(sql, { treeId: T, nodeId: turn.nodeId, holdId, estimateMicros: CREDIT, finishing: turn.finishing, now: 1 });
      if (!held.ok) return { kind: "out_of_budget", report: "partial" };
      if (turn.nodeId !== ROOT) peak = Math.max(peak, ++busy);
      await Promise.resolve();
      settleCharge(sql, { treeId: T, holdId, actualMicros: CREDIT });
      const out = await script(turn);
      if (turn.nodeId !== ROOT) busy--;
      return out;
    },
  };
}
const ask = (credits: number, ...goals: string[]): TurnResult => ({ kind: "spawn", children: goals.map(goal => ({ goal, allotMicros: credits * CREDIT })) });

describe("Deep Solve scheduler", () => {
  it("runs workers, sub-workers and sub-sub-workers and passes reports up", async () => {
    const sql = setup();
    const h = host(sql, turn => {
      if (turn.reports.length) return { kind: "done", report: `${turn.goal}(${turn.reports.map(r => r.report).sort().join(",")})` };
      if (turn.level === 0) return ask(200, "a", "b");
      if (turn.level === 1) return ask(60, `${turn.goal}1`);
      if (turn.level === 2) return ask(20, `${turn.goal}x`);
      return { kind: "done", report: turn.goal };
    });
    await expect(runTree(sql, T, h)).resolves.toEqual({ status: "answered", answer: "solve(a(a1(a1x)),b(b1(b1x)))", stoppedEarly: null });
    expect(h.turns.filter(turn => turn.level === 3).every(turn => !turn.mayPlan)).toBe(true);
    expect(readTree(sql, T)!.nodes.every(node => node.state === "done")).toBe(true);
  });

  it("never runs more workers at once than the plan allows, and parents do not hold places", async () => {
    const sql = setup(1000, { ...business, atOnce: 2 });
    const h = host(sql, turn => turn.reports.length ? { kind: "done", report: "ok" }
      : turn.level === 0 ? ask(150, "a", "b", "c", "d") : turn.level === 1 ? ask(20, `${turn.goal}1`, `${turn.goal}2`) : { kind: "done", report: "leaf" });
    await expect(runTree(sql, T, h)).resolves.toMatchObject({ status: "answered" });
    expect(h.peak()).toBe(2);
    expect(readTree(sql, T)!.nodes).toHaveLength(13);
  });

  it("writes the best answer from the reserve when the budget runs out", async () => {
    const sql = setup(12);
    let n = 0;
    const h = host(sql, turn => turn.finishing ? { kind: "done", report: "best so far" }
      : turn.level === 0 ? ask(2, `job ${n++}`, `job ${n++}`) : { kind: "done", report: "found" });
    await expect(runTree(sql, T, h)).resolves.toEqual({ status: "answered", answer: "best so far", stoppedEarly: "budget" });
    expect(readTree(sql, T)!.usedMicros).toBeLessThanOrEqual(12 * CREDIT);
  });

  it("tells a node it may not plan once it has used all its workers", async () => {
    const sql = setup();
    let n = 0;
    const h = host(sql, turn => turn.level > 0 || !turn.mayPlan ? { kind: "done", report: "x" } : ask(5, ...Array.from({ length: 6 }, () => `job ${n++}`)));
    await expect(runTree(sql, T, h)).resolves.toMatchObject({ status: "answered" });
    expect(h.turns.filter(turn => turn.level === 0).map(turn => turn.mayPlan)).toEqual([true, false]);
  });

  it("stops after two planner rounds with nothing new", async () => {
    const sql = setup();
    let n = 0;
    const h = host(sql, turn => turn.finishing ? { kind: "done", report: "no more" }
      : turn.level === 0 ? { ...ask(10, `try ${n++}`), progress: false } as TurnResult : { kind: "done", report: "nothing" });
    await expect(runTree(sql, T, h)).resolves.toEqual({ status: "answered", answer: "no more", stoppedEarly: "no_progress" });
    expect(h.turns.filter(turn => turn.level === 0)).toHaveLength(3);
  });

  it("ends a planner that keeps asking", async () => {
    const sql = setup();
    let n = 0;
    const h = host(sql, turn => turn.finishing ? { kind: "done", report: "enough" } : turn.level === 0 ? ask(2, `again ${n++}`) : { kind: "done", report: "x" });
    await expect(runTree(sql, T, h)).resolves.toMatchObject({ status: "answered", answer: "enough" });
    expect(h.turns.filter(turn => turn.level === 0)).toHaveLength(8);
  });

  it("lets other workers go on while one waits for the person, then resumes it", async () => {
    const sql = setup();
    let approved = false;
    const h = host(sql, turn => turn.reports.length ? { kind: "done", report: turn.reports.map(r => r.report).sort().join("+") }
      : turn.level === 0 ? ask(20, "send", "read") : turn.goal === "send" && !approved ? { kind: "needs_you" } : { kind: "done", report: turn.goal });
    await expect(runTree(sql, T, h)).resolves.toEqual({ status: "waiting_for_you" });
    const waiting = readTree(sql, T)!.nodes.find(node => node.state === "needs_you")!;
    expect(waiting.goal).toBe("send");
    approved = true;
    setNodeState(sql, { treeId: T, nodeId: waiting.id, state: "waiting", now: 1 });
    await expect(runTree(sql, T, h)).resolves.toMatchObject({ status: "answered", answer: "read+send" });
  });

  it("pauses at the usage limit and continues later without repeating finished work", async () => {
    const sql = setup();
    let limited = true;
    const h = host(sql, turn => turn.reports.length ? { kind: "done", report: "done" }
      : turn.level === 0 ? ask(20, "one", "two") : turn.goal === "two" && limited ? { kind: "paused" } : { kind: "done", report: turn.goal });
    await expect(runTree(sql, T, h)).resolves.toEqual({ status: "paused" });
    limited = false;
    recoverTree(sql, T);
    await expect(runTree(sql, T, h)).resolves.toMatchObject({ status: "answered" });
    expect(h.turns.filter(turn => turn.goal === "one")).toHaveLength(1);
    await expect(runTree(sql, T, h)).resolves.toMatchObject({ status: "answered", answer: "done" });
  });

  it("stops everything and ignores late results", async () => {
    const sql = setup();
    const h = host(sql, turn => {
      if (turn.level === 0) return ask(20, "a", "b");
      stopTree(sql, T);
      return { kind: "done", report: "late" };
    });
    await expect(runTree(sql, T, h)).resolves.toEqual({ status: "stopped" });
    expect(readTree(sql, T)!.nodes.every(node => node.state === "stopped")).toBe(true);
  });

  it("reports a failed worker to its parent instead of failing the run", async () => {
    const sql = setup();
    const h = host(sql, turn => {
      if (turn.reports.length) return { kind: "done", report: turn.reports[0]!.state };
      if (turn.level === 0) return ask(20, "boom");
      throw new Error("model_down");
    });
    await expect(runTree(sql, T, h)).resolves.toMatchObject({ status: "answered", answer: "failed" });
  });

  it("takes the task back from a silent worker and tells the planner", async () => {
    const sql = setup();
    const h = { ...host(sql, turn => turn.reports.length ? { kind: "done", report: turn.reports[0]!.report } as TurnResult
      : turn.level === 0 ? ask(20, "hang") : new Promise<TurnResult>(() => {})), claimMs: 5 };
    await expect(runTree(sql, T, h)).resolves.toMatchObject({ status: "answered", answer: expect.stringContaining("silent_worker") });
    expect(h.turns.find(turn => turn.goal === "hang")!.signal.aborted).toBe(true);
  });

  it("shows new workers what did not work, and does not start it again", async () => {
    const sql = setup();
    let round = 0;
    const h = host(sql, turn => {
      if (turn.level > 0) return turn.goal === "guess" ? { kind: "done", report: "no", deadEnd: "nothing to guess from" } : { kind: "done", report: "yes" };
      return ++round === 1 ? ask(20, "guess") : round === 2 ? ask(20, "guess", "measure") : { kind: "done", report: "answer" };
    });
    await expect(runTree(sql, T, h)).resolves.toMatchObject({ status: "answered" });
    expect(h.turns.filter(turn => turn.goal === "guess")).toHaveLength(1);
    expect(h.turns.find(turn => turn.goal === "measure")!.tried).toEqual([{ goal: "guess", why: "nothing to guess from" }]);
  });

  it("caps what one line of attack can be given", async () => {
    const sql = setup(100);
    const h = host(sql, turn => turn.reports.length ? { kind: "done", report: "ok" } : turn.level === 0 ? ask(60, "all in") : { kind: "done", report: "x" });
    await expect(runTree(sql, T, h)).resolves.toMatchObject({ status: "answered" });
    expect(readTree(sql, T)!.nodes[1]!.allotMicros).toBe(425_000);
  });

  // Found on staging 2027-01-01: two workers of 5 credits each on a 10 credit budget were both refused.
  it("gives workers that ask for too much an equal share", async () => {
    const sql = setup(10);
    const h = host(sql, turn => turn.reports.length ? { kind: "done", report: "sum" } : turn.level === 0 ? ask(5, "first", "second") : { kind: "done", report: "x" });
    await expect(runTree(sql, T, h)).resolves.toEqual({ status: "answered", answer: "sum", stoppedEarly: null });
    const [, first, second] = readTree(sql, T)!.nodes;
    expect([first!.state, second!.state]).toEqual(["done", "done"]);
    expect(first!.allotMicros + second!.allotMicros).toBeLessThanOrEqual(85_000);
  });

  it("ends at the plan's time limit", async () => {
    const sql = setup();
    const h = { ...host(sql, () => ask(20, "a")), now: () => business.maxMs };
    await expect(runTree(sql, T, h)).resolves.toEqual({ status: "time_limit" });
  });
});
