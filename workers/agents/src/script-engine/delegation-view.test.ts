import { describe, expect, it } from "vitest";
import { delegationView } from "./tool-surface.js";
import { assessBudget, DEFAULT_LOOP_BUDGET, resolveLoopBudget } from "./loop-budget.js";

const longBrief = "Detailed worker brief. ".repeat(400); // about 9,000 characters, like a real plan

function planResult(workerResult: Record<string, unknown>, status: "completed" | "failed" = "completed") {
  return {
    objective: "Read ten pages and report one fact each",
    tasks: [{ id: "t1", title: "browser: read ten pages", subtask_spec: longBrief, assigned_role: "browser" }],
    dispatch: {
      tasks: { t1: { status, workerId: "worker-1", result: { id: "worker-1", ok: status === "completed", ...workerResult } } },
      taskDefinitions: [{ id: "t1", subtask_spec: longBrief }],
    },
    context_isolation: "no_parent_conversation",
  };
}

describe("delegation results the planner can see", () => {
  it("puts the worker's answer inside the first 2,000 characters instead of the plan", () => {
    const view = delegationView(planResult({ output: { answer: "Zimbabwe population: 16.6 million (2024)." } }));
    const text = JSON.stringify(view);
    expect(text.slice(0, 2_000)).toContain("16.6 million");
    expect(text).not.toContain("Detailed worker brief");
    expect(view).toMatchObject({ status: "completed", completed: true, tasks: [{ id: "t1", status: "completed", worker_id: "worker-1" }] });
  });

  it("shows a bounded preview when the worker's result has no answer field", () => {
    const view = delegationView(planResult({ output: { facts: ["Harare founded 1890"] } })) as { tasks: Array<{ result_preview?: string }> };
    expect(view.tasks[0]?.result_preview).toContain("Harare founded 1890");
  });

  it("keeps the failure, status and message of an unfinished plan up front", () => {
    const raw = { ...planResult({ error: "navigation_denied" }, "failed"), status: "incomplete", completed: false, terminal: true,
      error_code: "goal_dag_incomplete", message: "This plan did not complete: t1=failed." };
    const view = delegationView(raw);
    const text = JSON.stringify(view);
    expect(text.slice(0, 2_000)).toContain("navigation_denied");
    expect(view).toMatchObject({ status: "incomplete", completed: false, message: raw.message, error_code: "goal_dag_incomplete", terminal: true });
  });

  it("passes through anything that is not a plan result", () => {
    expect(delegationView("plain")).toBe("plain");
    expect(delegationView({ ok: true })).toEqual({ ok: true });
  });
});

describe("interactive run budget", () => {
  it("has no default token ceiling and a 90-step runaway ceiling", () => {
    expect(DEFAULT_LOOP_BUDGET.maxTokens).toBeUndefined();
    expect(DEFAULT_LOOP_BUDGET.maxSteps).toBe(90);
    // The 15th call of a long batch that used 200,000 tokens so far may still run.
    expect(assessBudget(resolveLoopBudget(), { step: 15, stallSteps: 0, tokensUsed: 200_000, maxCallTokens: 15_000 } as never).verdict).toBe("continue");
  });

  it("still honours a ceiling a caller passes, as delegated workers do", () => {
    expect(assessBudget(resolveLoopBudget({ maxTokens: 100_000 }), { step: 3, stallSteps: 0, tokensUsed: 100_000, maxCallTokens: 10_000 } as never).verdict).toBe("exhausted");
  });
});

describe("Delegate hands the planner the worker's answer, not a spilled-file pointer", () => {
  it("compacts the whole receipt before anything is spilled", async () => {
    const { ScriptToolSurface } = await import("./tool-surface.js");
    const stored = new Map<string, string>();
    const bucket = {
      put: async (key: string, value: string) => { stored.set(key, value); },
      get: async () => null, head: async () => null, delete: async () => undefined,
      list: async () => ({ objects: [], truncated: false }),
    };
    const executeGoalDag = async (_objective: string, tasks: Array<{ id: string }>) => ({
      tasks: Object.fromEntries(tasks.map(task => [task.id, { status: "completed", workerId: "worker-1",
        result: { ok: true, output: { answer: "Python was first released in 1991." } } }])),
      taskDefinitions: tasks.map(task => ({ ...task, subtask_spec: longBrief })),
    });
    const env = {
      scriptsBucket: bucket, spaceId: "s", agentId: "a", tenantId: "t", platformSecret: "secret",
      scheduleToolOutputExpiry: async () => undefined, workerTokenBudget: 50_000, delegationDepth: 1,
      orchestration: { persistGoalTasks: async () => undefined, spawnSubAgent: async () => ({ id: "unused" }), executeGoalDag },
    };
    const tools = new ScriptToolSurface(env as never, ["goal-planner"], { plannerScope: "space" });
    const result = await tools.run("Delegate", { worker: "researcher", task: `Find when Python was first released. ${longBrief}` });
    expect(result.ok).toBe(true);
    const text = JSON.stringify(result.output);
    expect(text).toContain("first released in 1991");
    expect(text).not.toContain("Full output saved to");
  });
});

describe("the write guard judges a handoff once", () => {
  it("runs the calls a judged Delegate makes on its own behalf, and judges the next step again", async () => {
    const { ScriptToolSurface, mutationIntentOf } = await import("./tool-surface.js");
    const ran: string[] = [];
    const env = {
      scriptsBucket: { put: async () => undefined, get: async () => null, head: async () => null, delete: async () => undefined, list: async () => ({ objects: [], truncated: false }) },
      spaceId: "s", agentId: "a", tenantId: "t", platformSecret: "secret", workerTokenBudget: 50_000, delegationDepth: 1,
      scheduleToolOutputExpiry: async () => undefined,
      // A judge that wants a person for every one of these texts, as it may for one that says "delete".
      fastDecision: { noul: async () => ({ value: true, confidence: 0.99 }) },
      orchestration: { persistGoalTasks: async () => undefined, spawnSubAgent: async () => ({ id: "unused" }), executeGoalDag: async (_: string, tasks: Array<{ id: string }>) => {
        ran.push("dag");
        return { tasks: Object.fromEntries(tasks.map((task) => [task.id, { status: "completed", workerId: "w", result: { ok: true, output: { answer: "done" } } }])), taskDefinitions: tasks };
      } },
    } as Record<string, unknown>;
    const tools = new ScriptToolSurface(env as never, ["goal-planner"], { plannerScope: "space" });
    const handoff = { worker: "researcher", task: "Click the button in one row of the table" };
    expect((await tools.run("Delegate", handoff)).error).toBe("destructive_mutation_denied");
    env.writeCleared = mutationIntentOf("Delegate", handoff);
    expect((await tools.run("Delegate", handoff)).ok).toBe(true);
    expect(ran).toEqual(["dag"]);
    expect((await tools.run("Delegate", handoff)).error).toBe("destructive_mutation_denied");
    // A judgement on one text passes no other, and passes nothing that is not part of making the handoff.
    env.writeCleared = mutationIntentOf("Delegate", handoff);
    expect((await tools.run("Delegate", { ...handoff, task: "Delete every row" })).error).toBe("destructive_mutation_denied");
    expect((await tools.run("workers.delegate", handoff)).ok).toBe(false);
    expect(ran).toEqual(["dag"]);
  });
});
