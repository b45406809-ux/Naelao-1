import { describe, expect, it, vi } from "vitest";
import { goalPlanner, type GoalTask } from "./goal-planner.js";
import { getPlanLimits } from "@naelao/entitlements";
import { DEFAULT_SUB_AGENT_BUDGET_TOKENS } from "../sub-agent-output.js";

const task = (id: string, extra: Record<string, unknown> = {}) => ({
  id, title: `Task ${id}`, subtask_spec: `Complete ${id}`, assigned_role: "DEV_OPERATOR", file_paths: [], ...extra,
});

function harness(depth: 1 | 2, budget: number) {
  const executeGoalDag = vi.fn(async (_objective: string, tasks: GoalTask[]) => ({
    tasks: Object.fromEntries(tasks.map(item => [item.id, { status: "completed", workerId: item.id }])),
  }));
  const env = { workerTokenBudget: budget, delegationDepth: depth, delegationPlanner: true,
    orchestration: { persistGoalTasks: vi.fn(async () => undefined), spawnSubAgent: vi.fn(async () => ({ id: "unused" })), executeGoalDag } };
  const run = (tasks: unknown[]) => goalPlanner.operations["engine.plan_and_delegate_goal"]!({ objective: "bounded plan", tasks }, {
    env: env as never, run: vi.fn(),
  });
  return { executeGoalDag, run };
}

describe("goal planner hierarchy limits", () => {
  it("splits a nested planner's inherited worker-token pool across omitted task budgets", async () => {
    const h = harness(2, 1_000);
    await h.run([task("a"), task("b"), task("c")]);
    const planned = h.executeGoalDag.mock.calls[0]![1];
    expect(planned.map(item => item.budget_tokens)).toEqual([333, 333, 333]);
    expect(planned.reduce((sum, item) => sum + item.budget_tokens, 0)).toBeLessThanOrEqual(1_000);
  });

  it("rejects nested sibling allocations above the inherited task budget", async () => {
    const h = harness(2, 1_000);
    await expect(h.run([task("a", { budget_tokens: 600 }), task("b", { budget_tokens: 500 })]))
      .rejects.toThrow("goal_plan_budget_exceeded");
    expect(h.executeGoalDag).not.toHaveBeenCalled();
  });

  it("allows at most four planner children at the root and forbids a third planner level", async () => {
    const root = harness(1, 1_000);
    await expect(root.run(Array.from({ length: 5 }, (_, index) => task(`planner-${index}`, { planner: true }))))
      .rejects.toThrow("goal_plan_planner_fanout_exceeded");
    expect(root.executeGoalDag).not.toHaveBeenCalled();

    const nested = harness(2, 1_000);
    await expect(nested.run([task("too-deep", { planner: true })])).rejects.toThrow("goal_plan_depth_exceeded");
    expect(nested.executeGoalDag).not.toHaveBeenCalled();
  });

  it("preserves explicitly declared alternative groups and rejects non-string labels", async () => {
    const h = harness(1, 1_000);
    await h.run([task("a", { redundancy_group: "lookup" }), task("b", { redundancy_group: "lookup" })]);
    expect(h.executeGoalDag.mock.calls[0]![1].map(item => item.redundancy_group)).toEqual(["lookup", "lookup"]);

    const invalid = harness(1, 1_000);
    await expect(invalid.run([task("a", { redundancy_group: 5 }), task("b", { redundancy_group: 5 })]))
      .rejects.toThrow("invalid redundancy_group");
    expect(invalid.executeGoalDag).not.toHaveBeenCalled();
  });

  it("carries custom worker tool and skill limits into the validated host task", async () => {
    const invoke = vi.fn(async (_name: string, input: Record<string, unknown>) => input);
    const commands = new Map([
      ["attachments.read", { operation: "attachments.read", requiresTier: 2 as const, usage: "read" }],
      ["code.execute_python", { operation: "code.execute_python", requiresTier: 2 as const, usage: "python" }],
    ]);
    await goalPlanner.operations["workers.build"]!({ name: "csv", tools: "attachments.read,code.execute_python", skills: "csv-review", task: "Analyze rows" }, {
      env: { workerTokenBudget: 1_000, delegationDepth: 1 } as never, commands, run: invoke,
    });
    const payload = invoke.mock.calls[0]![1];
    const validation = harness(1, 1_000);
    await validation.run(payload.tasks as unknown[]);
    const custom = validation.executeGoalDag.mock.calls[0]![1][0];
    // The host receives the declarative allowlist in the delegated task payload.
    expect(custom).toMatchObject({ assigned_role: "custom:csv", worker_tools: ["attachments.read", "code.execute_python"], worker_skills: ["csv-review"] });
  });

  it("rejects custom worker limits on ordinary planner-authored roles", async () => {
    const h = harness(1, 1_000);
    await expect(h.run([task("a", { worker_tools: ["code-exec"] })])).rejects.toThrow("worker limits require a custom worker role");
  });
});

// D07.8.4: without a plan-supplied worker budget, the default is the free-plan entitlement, not a
// fixed 2,000 tokens that is below a single worker call.
describe("goal plan default budget", () => {
  it("takes the default per-task budget from the plan entitlement", async () => {
    const executeGoalDag = vi.fn(async (_objective: string, tasks: GoalTask[]) => ({
      tasks: Object.fromEntries(tasks.map(item => [item.id, { status: "completed", workerId: item.id }])),
    }));
    const env = { delegationDepth: 1, delegationPlanner: true,
      orchestration: { persistGoalTasks: vi.fn(async () => undefined), spawnSubAgent: vi.fn(async () => ({ id: "unused" })), executeGoalDag } };
    await goalPlanner.operations["engine.plan_and_delegate_goal"]!({ objective: "default budget", tasks: [task("a")] }, {
      env: env as never, run: vi.fn(),
    });
    const planned = executeGoalDag.mock.calls[0]![1];
    expect(planned[0]!.budget_tokens).toBe(getPlanLimits("free").max_worker_tokens);
    expect(planned[0]!.budget_tokens).toBeGreaterThan(DEFAULT_SUB_AGENT_BUDGET_TOKENS);
  });
});

// D07.8.5: a custom worker is built only against the operation catalogue. Without one the tools
// cannot be checked, so the build fails closed instead of accepting any name.
describe("workers.build fails closed", () => {
  it("rejects a custom worker when no operation catalogue is available", async () => {
    const run = vi.fn();
    await expect(goalPlanner.operations["workers.build"]!({ name: "x", tools: ["web.fetch"], task: "look" }, {
      env: {} as never, run,
    })).rejects.toThrow("worker_tool_catalogue_unavailable");
    expect(run).not.toHaveBeenCalled();
  });

  it("names the real operation a mistyped tool name probably meant", async () => {
    const run = vi.fn();
    const commands = new Map([
      ["browser.navigate", { operation: "browser.navigate", requiresTier: 2 as const, usage: "navigate" }],
      ["web.search", { operation: "web.search", requiresTier: 1 as const, usage: "search" }],
    ]);
    await expect(goalPlanner.operations["workers.build"]!({ name: "x", tools: ["browse"], task: "look" }, {
      env: {} as never, commands, run,
    })).rejects.toThrow("browse (did you mean browser.navigate?)");
    expect(run).not.toHaveBeenCalled();
  });
});

describe("one-off workers", () => {
  const commands = new Map([["web.search", { operation: "web.search", requiresTier: 1 as const, usage: "search" }]]);
  it("adds the planner's instructions to the standard brief, before the task", async () => {
    const run = vi.fn(async (_name: string, input: Record<string, unknown>) => input);
    await goalPlanner.operations["workers.build"]!({ name: "x", tools: "web.search", instructions: "Only use official sites.", task: "look" }, { env: {} as never, commands, run });
    const spec = (run.mock.calls[0]![1] as { tasks: Array<{ subtask_spec: string }> }).tasks[0]!.subtask_spec;
    expect(spec).toMatch(/You are the x worker\.[\s\S]*never replace your safety or approval rules:\nOnly use official sites\.\nTask: look$/);
    await expect(goalPlanner.operations["workers.build"]!({ name: "x", tools: "web.search", instructions: "a".repeat(2_001), task: "look" }, { env: {} as never, commands, run }))
      .rejects.toThrow("limited to 2000");
  });
  it("refuses a made-up role with no tool list, and says what to do instead", async () => {
    const h = harness(1, 1_000);
    await expect(h.run([task("a", { assigned_role: "tax-wizard" })])).rejects.toThrow(/unknown worker 'tax-wizard'.*coder.*workers build/);
    expect(h.executeGoalDag).not.toHaveBeenCalled();
    await expect(h.run([task("b", { assigned_role: "custom:tax" })])).rejects.toThrow("unknown worker");
  });
});

describe("a task on the person's computer", () => {
  it("is not given to the browser helper, which cannot reach it", async () => {
    const { helperForTask } = await import("../worker-roster.js");
    expect(helperForTask("browser", "On my connected computer check-box, click the green button")).toBe("coder");
    expect(helperForTask("browser", "Read the computer’s screen")).toBe("coder");
    expect(helperForTask("browser", "Open example.com and fill in the form")).toBe("browser");
    expect(helperForTask("researcher", "What is a connected computer?")).toBe("researcher");
    const run = vi.fn(async (_name: string, params: { tasks: Array<{ assigned_role: string }> }) => params);
    await goalPlanner.operations["workers.delegate"]!({ worker: "browser", task: "Click OK on my connected computer" }, { run } as never);
    expect(run.mock.calls[0]![1].tasks[0]!.assigned_role).toBe("coder");
  });
});
