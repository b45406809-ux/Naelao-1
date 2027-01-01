/** What a person sees a worker called. A worker's stored goal is the brief written for the model, which is never shown:
 *  the name is the worker's role and the first line of its task. */
import { WORKER_ROSTER } from "./worker-roster.js";

const BRIEF = /You are the (.{1,40}?) worker\./;
/** Text that reads as instructions to a model rather than a task. */
const INTERNAL = /^(<|\{|you are\b|investigate the failed task|continue this same worker|dependency results)/i;

export function workerName(goal: string, role?: string): { name: string; role?: string } {
  const label = BRIEF.exec(goal)?.[1] ?? WORKER_ROSTER.find((worker) => worker.id === role)?.title;
  // A brief ends with "Task: …". Anything else is the task itself, perhaps inside the planner's wrapper.
  const at = goal.lastIndexOf("\nTask: ");
  const text = at >= 0 ? goal.slice(at + 7) : goal.replace(/^\s*<isolated_subtask>/, "");
  const line = text.split("</")[0]!.split("\n").map((part) => part.trim()).find(Boolean) ?? "";
  const task = INTERNAL.test(line) ? "" : line.length > 60 ? `${line.slice(0, 59).trimEnd()}…` : line;
  return { name: [label, task].filter(Boolean).join(": ") || "Worker", ...(label ? { role: label } : {}) };
}
