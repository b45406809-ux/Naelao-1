import { describe, expect, it, vi } from "vitest";
import { executeGoalDag, type GoalDagHost, type GoalDagJournal, type GoalWorkerResult } from "./goal-dag.js";
import { MAX_PLAN_REVIEWS, parsePlanOps, plannedAdditions, type PlanOp, type PlanReviewInput } from "./goal-review.js";
import type { GoalTask } from "./prebuilt/goal-planner.js";

const task = (id: string, dependencies: string[] = []): GoalTask => ({ id, dependencies, title: id, subtask_spec: `do ${id}`, assigned_role: "schema-validator", file_paths: [`src/${id}.ts`], budget_tokens: 1800 });

/** Workers finish only when the test says so, so "while the others are still running" is real. */
function fixture(ops: (input: PlanReviewInput) => PlanOp[] = () => []) {
  let saved: GoalDagJournal | undefined;
  const waiting = new Map<string, (result: GoalWorkerResult) => void>();
  const launched: Array<{ id: string; spec: string; handoffs: string[] }> = [];
  const reviews: PlanReviewInput[] = [];
  const host: GoalDagHost = {
    concurrency: 4, taskBlackboardEnabled: true, workerId: id => `worker:${id}`,
    load: async () => saved && structuredClone(saved), save: async journal => { saved = structuredClone(journal); },
    publish: async () => undefined, recover: async () => undefined,
    launch: (item, id, handoffs) => new Promise(resolve => {
      launched.push({ id: item.id, spec: item.subtask_spec, handoffs: handoffs.map(h => h.taskId) });
      waiting.set(item.id, resolve);
    }),
    reviewPlan: async input => { reviews.push(input); return ops(input); },
    remainingTaskBudgetTokens: async () => 1000,
    admitExpansion: async () => ({ ok: true }),
  };
  const finish = async (id: string, ok = true, output: unknown = `${id} done`) => {
    await vi.waitFor(() => expect(waiting.has(id)).toBe(true));
    waiting.get(id)!({ id: `worker:${id}`, ok, ...(ok ? { output } : { error: "boom", status: "failed" }) });
    waiting.delete(id);
  };
  return { host, finish, launched, reviews, waiting, saved: () => saved! };
}

describe("planner review after each result (D07.P16.b)", () => {
  it("reads a result while others still run, and drops a task that is no longer needed", async () => {
    const f = fixture(input => input.finished[0]!.id === "a" ? [{ op: "cancel", id: "c" }] : []);
    const done = executeGoalDag([task("a"), task("b"), task("c", ["a"]), task("d", ["c"])], f.host);
    await f.finish("a");
    await vi.waitFor(() => expect(f.saved().tasks.c?.status).toBe("cancelled"));
    expect(f.saved().tasks.b?.status).toBe("running");
    expect(f.reviews[0]).toMatchObject({ finished: [{ id: "a", result: '"a done"' }], unfinished: [{ id: "b", status: "running" }, { id: "c", status: "pending" }, { id: "d" }] });
    await f.finish("d");
    await f.finish("b");
    const journal = await done;
    expect(f.launched.map(item => item.id)).toEqual(["a", "b", "d"]);
    expect(f.launched.at(-1)!.handoffs).toEqual([]);
    expect(journal.tasks.d?.status).toBe("completed");
    expect(journal.escalations).toEqual([]);
  });

  it("rewrites a pending task before it starts, and the journal resumes with the new wording", async () => {
    const f = fixture(() => [{ op: "change", id: "b", subtask_spec: "use the staging table" }]);
    const done = executeGoalDag([task("a"), task("b", ["a"])], f.host);
    await f.finish("a");
    await f.finish("b");
    await done;
    expect(f.launched[1]).toMatchObject({ id: "b", spec: "use the staging table" });
    await executeGoalDag([task("a"), task("b", ["a"])], f.host);
    expect(f.launched).toHaveLength(2);
  });

  it("adds a task within the approved plan and gives it the result it follows", async () => {
    const f = fixture(input => input.finished[0]!.id === "a"
      ? [{ op: "add", id: "extra", title: "Check it", subtask_spec: "check what a found", like: "a", after: ["a"] }] : []);
    const done = executeGoalDag([task("a"), task("b")], f.host);
    await f.finish("a");
    await f.finish("r1-extra");
    await f.finish("b");
    const journal = await done;
    expect(journal.tasks["r1-extra"]?.status).toBe("completed");
    expect(f.launched.find(item => item.id === "r1-extra")!.handoffs).toEqual(["a"]);
    expect(journal.taskDefinitions!.find(item => item.id === "r1-extra")).toMatchObject({ file_paths: ["src/a.ts"], assigned_role: "schema-validator", budget_tokens: 1000 });
  });

  it("stops a running task, and gives a running one new instructions", async () => {
    const f = fixture(input => input.finished[0]!.id === "a" ? [{ op: "cancel", id: "b" }, { op: "change", id: "c", subtask_spec: "narrower" }] : []);
    f.host.cancel = vi.fn(async () => ({ outcome: "requested" as const }));
    f.host.redirect = vi.fn(async () => true);
    const done = executeGoalDag([task("a"), task("b"), task("c")], f.host);
    await f.finish("a");
    await vi.waitFor(() => expect(f.host.redirect).toHaveBeenCalledWith(expect.objectContaining({ id: "c" }), "worker:c", "narrower"));
    expect(f.host.cancel).toHaveBeenCalledTimes(1);
    f.waiting.get("b")!({ id: "worker:b", ok: false, status: "terminated", error: "worker_cancelled" });
    await f.finish("c");
    expect((await done).tasks.b?.status).toBe("cancelled");
  });

  it("lets the planner replace work after a failure, and otherwise blocks what came after it", async () => {
    const replaced = fixture(input => input.finished[0]!.status === "failed"
      ? [{ op: "cancel", id: "b" }, { op: "add", id: "other", title: "Other way", subtask_spec: "try another way", like: "a", after: [] }] : []);
    const done = executeGoalDag([task("a"), task("b", ["a"]), task("c")], replaced.host);
    await replaced.finish("a", false);
    await replaced.finish("r1-other");
    await replaced.finish("c");
    const journal = await done;
    expect(journal.tasks.b?.status).toBe("cancelled");
    expect(journal.tasks["r1-other"]?.status).toBe("completed");

    const kept = fixture();
    const blocked = executeGoalDag([task("a"), task("b", ["a"]), task("c")], kept.host);
    await kept.finish("a", false);
    await kept.finish("c");
    expect((await blocked).tasks.b?.status).toBe("blocked");
  });

  it("puts results that arrive during a review into one next round, and stops after the limit", async () => {
    const f = fixture();
    let release!: () => void;
    const first = new Promise<void>(resolve => { release = resolve; });
    f.host.reviewPlan = async input => { f.reviews.push(input); if (f.reviews.length === 1) await first; return []; };
    const ids = ["a", "b", "c", "d"];
    const done = executeGoalDag([...ids.map(id => task(id)), task("z", ids)], f.host);
    await f.finish("a");
    await vi.waitFor(() => expect(f.reviews).toHaveLength(1));
    await f.finish("b");
    await f.finish("c");
    await vi.waitFor(() => expect(f.saved().tasks.c?.status).toBe("completed"));
    release();
    await f.finish("d");
    await f.finish("z");
    await done;
    expect(f.reviews.map(review => review.finished.map(item => item.id))[1]).toEqual(["b", "c"]);
    expect(f.reviews.length).toBeLessThanOrEqual(MAX_PLAN_REVIEWS);
  });

  it("spends no more than the limit of planner turns, and none when nothing is left to change", async () => {
    const chain = Array.from({ length: 8 }, (_, i) => task(`t${i}`, i ? [`t${i - 1}`] : []));
    const f = fixture();
    const done = executeGoalDag(chain, f.host);
    for (const item of chain) await f.finish(item.id);
    await done;
    expect(f.reviews).toHaveLength(MAX_PLAN_REVIEWS);

    const single = fixture();
    const one = executeGoalDag([task("only")], single.host);
    await single.finish("only");
    await one;
    expect(single.reviews).toHaveLength(0);
  });

  it("keeps the plan when the review fails", async () => {
    const f = fixture();
    f.host.reviewPlan = async () => { throw new Error("model_down"); };
    const done = executeGoalDag([task("a"), task("b", ["a"])], f.host);
    await f.finish("a");
    await f.finish("b");
    expect((await done).tasks.b?.status).toBe("completed");
  });
});

describe("plan revision input", () => {
  it("drops anything it cannot read", () => {
    expect(parsePlanOps("no json")).toEqual([]);
    expect(parsePlanOps('{"ops":"cancel"}')).toEqual([]);
    expect(parsePlanOps('Sure: {"ops":[{"op":"cancel","id":"a"},{"op":"run","id":"b"},{"op":"change","id":"c"},{"op":"cancel","id":"../x"}]}')).toEqual([{ op: "cancel", id: "a" }]);
  });

  it("gives an added task no more than the plan already allowed", () => {
    const add: PlanOp = { op: "add", id: "n", title: "n", subtask_spec: "n", like: "a", after: ["missing"] };
    const source: GoalTask = { ...task("a"), planner: true, acceptance_criteria: ["x"], worker_tools: undefined };
    expect(plannedAdditions([add], [source], 1, 100_000)[0]).toMatchObject({ budget_tokens: 1800, planner: false, dependencies: [], file_paths: ["src/a.ts"] });
    expect(plannedAdditions([add], [source], 1, 0)).toEqual([]);
    expect(plannedAdditions([{ ...add, like: "nobody" }], [source], 1, 100_000)).toEqual([]);
    expect(plannedAdditions([add], Array.from({ length: 12 }, (_, i) => task(i ? `t${i}` : "a")), 1, 100_000)).toEqual([]);
  });
});
