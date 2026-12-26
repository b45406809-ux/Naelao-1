/** NPB-2 (master spec D07): 20 graph shapes through the goal scheduler. No model, no spend. */
import { describe, expect, it } from "vitest";
import { executeGoalDag, type GoalDagHost, type GoalDagJournal } from "./goal-dag.js";
import type { GoalTask } from "./prebuilt/goal-planner.js";

type Shape = Record<string, string[]>;
const names = (n: number, p = "t") => Array.from({ length: n }, (_, i) => `${p}${i}`);
const independent = (n: number): Shape => Object.fromEntries(names(n).map((id) => [id, []]));
const chain = (n: number, p = "c"): Shape => Object.fromEntries(names(n, p).map((id, i) => [id, i ? [`${p}${i - 1}`] : []]));
const fanOut = (n: number): Shape => ({ root: [], ...Object.fromEntries(names(n).map((id) => [id, ["root"]])) });
const fanIn = (n: number): Shape => ({ ...independent(n), join: names(n) });

const SHAPES: Record<string, Shape> = {
  single: independent(1), pair: independent(2), four: independent(4), eight: independent(8),
  chain3: chain(3), chain8: chain(8), fanOut4: fanOut(4), fanOut7: fanOut(7), fanIn4: fanIn(4), fanIn7: fanIn(7),
  diamond: { a: [], b: ["a"], c: ["a"], d: ["b", "c"] },
  doubleDiamond: { a: [], b: ["a"], c: ["a"], d: ["b", "c"], e: ["d"], f: ["d"], g: ["e", "f"] },
  twoChains: { ...chain(4, "x"), ...chain(4, "y") },
  longAndWide: { ...chain(4), ...independent(4) },
  tree: { a: [], b: ["a"], c: ["a"], d: ["b"], e: ["b"], f: ["c"], g: ["c"] },
  inverseTree: { a: [], b: [], c: [], d: [], e: ["a", "b"], f: ["c", "d"], g: ["e", "f"] },
  layers: { a: [], b: [], c: ["a", "b"], d: ["a", "b"], e: ["c", "d"], f: ["c", "d"] },
  skipEdge: { a: [], b: ["a"], c: ["b"], d: ["a", "c"] },
  uneven: { a: [], b: [], c: ["a"], d: ["c"], e: ["b"] },
  mixed: { a: [], b: [], c: ["a"], d: ["a", "b"], e: ["b"], f: ["c", "d", "e"], g: [] },
};

const HOST_CONCURRENCY = 4;

/** Rounds a perfect scheduler needs for equal-length tasks: always start the longest remaining paths first. */
function idealRounds(shape: Shape): number {
  const height = (id: string): number => 1 + Math.max(0, ...Object.keys(shape).filter((other) => shape[other]!.includes(id)).map(height));
  const done = new Set<string>();
  let rounds = 0;
  for (; done.size < Object.keys(shape).length; rounds++) {
    Object.keys(shape).filter((id) => !done.has(id) && shape[id]!.every((d) => done.has(d)))
      .sort((a, b) => height(b) - height(a)).slice(0, HOST_CONCURRENCY).forEach((id) => done.add(id));
  }
  return rounds;
}

async function run(shape: Shape) {
  const tasks: GoalTask[] = Object.entries(shape).map(([id, dependencies]) => ({ id, dependencies, title: id, subtask_spec: `do ${id}`,
    assigned_role: "schema-validator", file_paths: [`src/${id}.ts`], budget_tokens: 1800 }));
  let saved: GoalDagJournal | undefined;
  const waiting: Array<() => void> = [];
  const finished = new Set<string>(), launched: string[] = [], early: string[] = [];
  const host: GoalDagHost = { concurrency: HOST_CONCURRENCY, workerId: (id) => `worker:${id}`,
    load: async () => saved && structuredClone(saved), save: async (journal) => { saved = structuredClone(journal); },
    publish: async () => undefined, recover: async () => undefined,
    launch: (task, workerId, handoffs) => {
      launched.push(task.id);
      if (!shape[task.id]!.every((d) => finished.has(d)) || handoffs.length !== shape[task.id]!.length) early.push(task.id);
      return new Promise((resolve) => waiting.push(() => { finished.add(task.id); resolve({ id: workerId, ok: true, output: task.id }); }));
    },
  };
  let settled = false, rounds = 0;
  const result = executeGoalDag(tasks, host).finally(() => { settled = true; });
  while (!settled) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    const round = waiting.splice(0);
    if (round.length) { rounds += 1; round.forEach((finish) => finish()); }
  }
  const journal = await result;
  const correct = !early.length && launched.length === tasks.length && new Set(launched).size === tasks.length
    && Object.values(journal.tasks).every((state) => state.status === "completed");
  return { correct, rounds, ideal: idealRounds(shape) };
}

describe("NPB-2 planner graph fixtures", () => {
  it("runs all 20 shapes correctly and keeps at least 90% of the ideal parallelism", async () => {
    const results = await Promise.all(Object.entries(SHAPES).map(async ([name, shape]) => ({ name, ...(await run(shape)) })));
    expect(results).toHaveLength(20);
    expect(results.filter((r) => !r.correct).map((r) => r.name)).toEqual([]);
    const achieved = results.reduce((sum, r) => sum + r.ideal / r.rounds, 0) / results.length;
    console.log(JSON.stringify({ bench: "NPB-2", correct: `${results.length}/${results.length}`, parallelism_vs_ideal: Number(achieved.toFixed(3)),
      slower: results.filter((r) => r.rounds > r.ideal).map((r) => `${r.name} ${r.rounds}/${r.ideal}`) }));
    expect(achieved).toBeGreaterThanOrEqual(0.9);
  });
});
