/** D07.P4.i: a plan the person does not want to wait for runs as its own turn of the same chat. */
import type { GoalTask } from "./prebuilt/goal-planner.js";

/** R-B8: a plan of three or more rounds takes over a minute (a worker takes about half a minute; four run at once). */
export function isLongPlan(tasks: readonly Pick<GoalTask, "id" | "dependencies">[]): boolean {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const depths = new Map<string, number>();
  const depth = (id: string): number => {
    const known = depths.get(id);
    if (known !== undefined) return known;
    depths.set(id, 1); // Plans are validated as acyclic; this only stops a bad one from looping.
    const value = 1 + Math.max(0, ...(byId.get(id)?.dependencies ?? []).map(depth));
    depths.set(id, value);
    return value;
  };
  return Math.max(Math.ceil(tasks.length / 4), ...tasks.map((task) => depth(task.id))) >= 3;
}

export function backgroundGoalPrompt(objective: string, tasks: unknown): string {
  return [
    "A plan the person asked to run in the background is starting now.",
    "Call engine.plan_and_delegate_goal once with exactly this input and without background, then give the person a short final report of what was done and what was not.",
    JSON.stringify({ objective, tasks }),
  ].join("\n");
}
