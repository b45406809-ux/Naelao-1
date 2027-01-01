import { describe, expect, it } from "vitest";
import { deepSolveSize } from "@naelao/billing-core";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { ensureDeepSolveSchema, readTree, startTree } from "./ledger.js";
import { createDeepSolveHost, type WorkerRequest } from "./host.js";
import { runTree } from "./scheduler.js";

const CREDIT = 10_000, T = "t";

function setup(credits: number) {
  const sql = createDOStorage().sql;
  ensureDeepSolveSchema(sql);
  startTree(sql, { treeId: T, goal: "solve", budgetMicros: credits * CREDIT, size: deepSolveSize("growth")!, now: 0 });
  return sql;
}

describe("Deep Solve host", () => {
  it("gives every worker a limit and never passes the budget, even when each spends all of it", async () => {
    const sql = setup(100);
    const limits: number[] = [];
    let n = 0;
    const host = createDeepSolveHost({ sql, treeId: T, now: () => 1, async runWorker({ prompt, maxCostMicros }: WorkerRequest) {
      limits.push(maxCostMicros);
      const text = prompt.includes("last turn") || prompt.includes("cannot ask") ? "done"
        : JSON.stringify({ deep_solve: "split", workers: [{ task: `t${n++}`, credits: 5 }, { task: `t${n++}`, credits: 5 }] });
      return { status: "ok", text, costMicros: maxCostMicros };
    } });
    const outcome = await runTree(sql, T, host);
    expect(outcome.status).toBe("answered");
    expect(limits.every(limit => limit >= 2 * CREDIT)).toBe(true);
    expect(readTree(sql, T)!.usedMicros).toBeLessThanOrEqual(100 * CREDIT);
  });

  it("keeps the money counted when a worker's cost is unknown", async () => {
    const sql = setup(100);
    const host = createDeepSolveHost({ sql, treeId: T, now: () => 1, async runWorker() { return { status: "ok", text: "42", costMicros: null }; } });
    await expect(runTree(sql, T, host)).resolves.toMatchObject({ status: "answered", answer: "42" });
    expect(readTree(sql, T)!.usedMicros).toBeGreaterThan(0);
  });
});
