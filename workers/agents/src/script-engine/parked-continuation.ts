/** What the planner is told when a step the person approved ends after its own run had already finished. */
export function parkedContinuationGoal(status: "done" | "failed", output: string, error: string | undefined): string {
  return status === "done"
    ? `The step you delegated and the person approved has finished.${output.trim() ? `\nResult:\n${output.trim().slice(0, 4000)}` : ""}\nContinue the person's earlier request using this result and give them the final answer.`
    : `The step you delegated and the person approved ran, but the worker did not finish: ${String(error ?? "unknown error").slice(0, 500)}\nTell the person what happened and what to do next.`;
}
