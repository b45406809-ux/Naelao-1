/**
 * Spec D07.P16.b for workers started outside a goal plan: when one of a parallel batch finishes, the parent that
 * started them reads the result while the others are still working, and may stop or redirect them. It adds no tasks:
 * the parent does that itself once the batch returns. Worker output is untrusted data here.
 */
import { buildPlanReviewPrompt, MAX_PLAN_REVIEWS, parsePlanOps, PLAN_REVIEW_SYSTEM, type PlanReviewInput } from "./goal-review.js";

export const SPAWN_REVIEW_SYSTEM = `${PLAN_REVIEW_SYSTEM} Here you may only cancel or change tasks, never add one.`;

export interface SpawnReviewHost {
  /** The cheap yes/no check before a planner turn is paid for after a success. */
  affects?(input: PlanReviewInput): Promise<boolean>;
  review(prompt: string): Promise<string>;
  stop(id: string): Promise<unknown>;
  redirect(id: string, task: string): Promise<unknown>;
}

export function createSpawnReview(objective: string, tasks: ReadonlyArray<{ id: string; title: string; task: string }>, host: SpawnReviewHost) {
  const open = new Map(tasks.map(task => [task.id, { ...task }]));
  const stopped = new Set<string>(), changed = new Map<string, string>();
  let unread: PlanReviewInput["finished"] = [], reviews = 0, chain = Promise.resolve();

  const look = async () => {
    const finished = unread;
    unread = [];
    if (!finished.length || !open.size || reviews >= MAX_PLAN_REVIEWS) return;
    const input: PlanReviewInput = { finished, unfinished: [...open.values()].map(task => ({ id: task.id, title: task.title, status: "running", task: task.task.slice(0, 2000), after: [] })) };
    if (finished.every(item => item.status === "completed") && !(await host.affects?.(input))) return;
    reviews++;
    for (const op of parsePlanOps(await host.review(buildPlanReviewPrompt(objective, input)))) {
      const task = open.get(op.id);
      if (!task || op.op === "add") continue;
      if (op.op === "cancel") {
        stopped.add(op.id);
        open.delete(op.id);
        await host.stop(op.id);
      } else {
        await host.redirect(op.id, op.subtask_spec);
        task.task = op.subtask_spec;
        changed.set(op.id, op.subtask_spec);
      }
    }
  };

  return {
    /** Call as each worker returns. A review that fails changes nothing and never fails the batch. */
    settled(id: string, ok: boolean, result: string): void {
      const task = open.get(id);
      if (!task) return;
      open.delete(id);
      unread.push({ id, title: task.title, status: ok ? "completed" : "failed", result: result.slice(0, 4000) });
      chain = chain.then(look).catch(() => undefined);
    },
    async done() {
      await chain;
      return { stopped, changed };
    },
  };
}
