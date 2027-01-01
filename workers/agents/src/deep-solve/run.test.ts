import { describe, expect, it } from "vitest";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { readTree } from "./ledger.js";
import { microsPerToken, openDeepSolve, outcomeMessage, runDeepSolve, type SubAgentSpawner } from "./run.js";

const T = "t";
const open = (sql: ReturnType<typeof createDOStorage>["sql"], plan = "growth", budgetCredits = 100) =>
  openDeepSolve(sql, { treeId: T, plan, goal: "solve", budgetCredits });

function spawner(reply: (goal: string) => { ok: boolean; output?: string; status?: string }) {
  const budgets: number[] = [];
  const s: SubAgentSpawner = { microsPerToken: 0.1, maxWorkerTokens: 50_000, async stop() {},
    tokensUsed: () => 1_000,
    async spawn(task) { budgets.push(task.budget_tokens); return { results: [reply(task.goal)] }; } };
  return { s, budgets };
}

describe("Deep Solve run", () => {
  it("refuses Free, an empty task and a silly budget", () => {
    const sql = createDOStorage().sql;
    expect(open(sql, "free")).toBe("deep_solve_not_in_plan");
    expect(openDeepSolve(sql, { treeId: T, plan: "growth", goal: " ", budgetCredits: 10 })).toBe("deep_solve_goal_required");
    expect(open(sql, "growth", 1)).toBe("deep_solve_budget_invalid");
  });

  it("runs workers, charges their tokens and reports the answer", async () => {
    const sql = createDOStorage().sql;
    expect(open(sql)).toBeNull();
    let asked = false;
    const { s, budgets } = spawner(goal => {
      if (!asked) { asked = true; return { ok: true, output: '{"deep_solve":"split","workers":[{"task":"part","credits":10}]}' }; }
      return { ok: true, output: goal.includes("Reports from your workers") ? '<untrusted_subagent_result>\nfinal\n</untrusted_subagent_result>' : '{"deep_solve":"answer","report":"part done"}' };
    });
    const outcome = await runDeepSolve(sql, T, s);
    expect(outcome).toEqual({ status: "answered", answer: "final", stoppedEarly: null });
    expect(budgets).toEqual([50_000, 50_000, 50_000]);
    expect(readTree(sql, T)!.usedMicros).toBe(300);
    expect(outcomeMessage(outcome, 300)).toBe("final\n\nDeep Solve used 0.0 credits.");
  });

  it("does not claim an action happened when a worker waits for approval", async () => {
    const sql = createDOStorage().sql;
    open(sql);
    const { s } = spawner(() => ({ ok: false, status: "awaiting_human_input" }));
    await expect(runDeepSolve(sql, T, s)).resolves.toMatchObject({ status: "failed", error: expect.stringContaining("not done") });
  });

  it("prices a token from mostly input", () => {
    expect(microsPerToken({ inputUsdPerToken: 1e-7, outputUsdPerToken: 4e-7 })).toBeCloseTo(0.13);
  });
});
