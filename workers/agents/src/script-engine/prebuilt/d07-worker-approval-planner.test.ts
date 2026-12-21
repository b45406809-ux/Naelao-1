// D07 / spec addendum 2026-12-20: the planner must see a worker's real pending approval (id and action),
// and must not be handed text to restate as its own question when a real approval exists.
import { describe, expect, it, vi } from "vitest";
import { goalPlanner, type GoalTask } from "./goal-planner.js";

const task = (id: string) => ({ id, title: `Task ${id}`, subtask_spec: `Complete ${id}`, assigned_role: "DEV_OPERATOR", file_paths: [] });

describe("D07 planner sees the worker's pending approval", () => {
  it("returns the worker's approval id and action to the planner, not only a status", async () => {
    const workerApproval = { approval_id: "appr-1", action_name: "browser.navigate", params: { url: "https://example.com" } };
    const executeGoalDag = vi.fn(async (_objective: string, tasks: GoalTask[]) => ({
      tasks: Object.fromEntries(tasks.map(item => [item.id, {
        status: "needs_review", workerId: item.id,
        result: { id: item.id, ok: false, status: "awaiting_human_input", pending_approval: workerApproval },
      }])),
    }));
    const env = { workerTokenBudget: 1_000, delegationDepth: 1, delegationPlanner: true,
      orchestration: { persistGoalTasks: vi.fn(async () => undefined), spawnSubAgent: vi.fn(async () => ({ id: "unused" })), executeGoalDag } };
    const result = await goalPlanner.operations["engine.plan_and_delegate_goal"]!({ objective: "open example.com", tasks: [task("t1")] }, {
      env: env as never, run: vi.fn(),
    }) as { status?: string; message?: string };

    expect(result.status).toBe("awaiting_human_input");
    // The approval the gateway holds must be visible to the planner, by id and by real action name.
    expect(JSON.stringify(result)).toContain("appr-1");
    expect(result.message ?? "").toContain("browser.navigate");
    // And the planner is told not to write its own approval question when a real approval exists.
    expect(result.message ?? "").toMatch(/do not (write|invent|ask)/i);
  });
});
