/** D07.P4.i: a plan the person does not want to wait for runs as its own turn of the same chat. */
export function backgroundGoalPrompt(objective: string, tasks: unknown): string {
  return [
    "A plan the person asked to run in the background is starting now.",
    "Call engine.plan_and_delegate_goal once with exactly this input and without background, then give the person a short final report of what was done and what was not.",
    JSON.stringify({ objective, tasks }),
  ].join("\n");
}
