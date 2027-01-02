/**
 * A refusal means "this cannot be done that way": the command does not exist in that form, or this bot may not run
 * it. Asking again cannot change it. The stall limit counts failures in a row, so one lookup, one piped command
 * (exit 0) or one helper reporting "completed" reset it, and a bot spent a person's whole allowance on the same
 * refusal. These are counted across the run instead, per thing refused. An ordinary failure (a missing file, a
 * timeout) is not a refusal and stays with the stall limit.
 */
export const MAX_SAME_REFUSAL = 4;

export interface RefusalStep { name: string; params: Record<string, unknown>; ok: boolean; output?: unknown; error?: string }

const commandOf = (step: RefusalStep): string => {
  const text = step.name === "Bash" ? step.params["commands"] ?? step.params["command"] : step.name === "Naelao" ? step.params["command"] : undefined;
  return typeof text === "string" ? text.trim().replace(/^naelao\s+/, "") : "";
};

/** What a line of a result refuses, or null when it is not a refusal. */
function refused(text: string, command: string): string | null {
  const denied = /^(?:planner_capability_boundary: delegate '([\w.:-]+)'|worker_skill_not_selected_for_task:([\w.:-]+))/.exec(text);
  if (denied) return `not allowed: ${denied[1] ?? denied[2]}`;
  // A usage line names no operation, so the refused thing is the command that was tried.
  if (/^usage: naelao\b/.test(text)) return `wrong command: ${command.replace(/^op\s+/, "").split(/\s+/)[0] ?? ""}`;
  const unknown = /^Unknown operation: ([\w.:-]+?)\.?(?:\s|$)/.exec(text);
  if (unknown) return `no such operation: ${unknown[1]}`;
  if (/^unknown worker\b/.test(text)) return "no such worker";
  return null;
}

function refusalsIn(step: RefusalStep): Set<string> {
  const command = commandOf(step);
  const lines: string[] = [];
  if (!step.ok) lines.push(step.error ?? "");
  // A pipe or `;` can end a refused command with exit 0, so read what `naelao` printed. Only for commands that ran it.
  else if (step.name === "Bash" && /\bnaelao\s/.test(String(step.params["commands"] ?? step.params["command"] ?? ""))) {
    const out = step.output as { stdout?: unknown; stderr?: unknown } | undefined;
    for (const line of `${out?.stdout ?? ""}\n${out?.stderr ?? ""}`.split("\n")) if (line.startsWith("naelao: ")) lines.push(line.slice(8));
  }
  return new Set(lines.map((line) => refused(line, command)).filter((key): key is string => key !== null));
}

/** The operation a successful step ran, which forgives earlier refusals of it. */
function ran(step: RefusalStep): string {
  const words = commandOf(step).split(/\s+/);
  return (words[0] === "op" ? words[1] : words[0]) || step.name;
}

/** The first thing refused MAX_SAME_REFUSAL times, with the words of the refusal; null while the run may go on. */
export function repeatedRefusal(steps: readonly RefusalStep[]): string | null {
  const counts = new Map<string, number>();
  for (const step of steps) {
    const keys = refusalsIn(step);
    if (keys.size === 0) {
      if (step.ok) for (const key of counts.keys()) if (key.endsWith(`: ${ran(step)}`)) counts.delete(key);
      continue;
    }
    for (const key of keys) {
      const count = (counts.get(key) ?? 0) + 1;
      if (count >= MAX_SAME_REFUSAL) return key;
      counts.set(key, count);
    }
  }
  return null;
}
