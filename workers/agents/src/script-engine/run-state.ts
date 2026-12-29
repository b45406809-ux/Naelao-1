// What a run keeps when its older tool output is cleared from the model's context: a full record in
// the run's private, sealed output store, plus the short notes the model wrote itself.
import { interceptPlatformCli } from "./virtual-cli.js";
import { storePrivateOutput } from "./tool-output.js";
import type { LoopStep } from "./step-context.js";
import type { PlanState, ScriptEngineEnv } from "./types.js";

/** Asking at three quarters leaves about 16,000 tokens, room for several more turns before the clearing. */
export const SAVE_STATE_PERCENT = 75;
const MAX_STEP_OUTPUT_CHARS = 1_500;
const MAX_STEPS_CHARS = 200_000;
const MAX_GOAL_CHARS = 20_000;

/** The size of the request just sent, against the point where older tool output is cleared. */
export interface ContextUsage { used_tokens: number; limit_tokens: number; times_cleared: number }

/** A step as the operation it ran: models reach plan.* through one `naelao` command, which is recorded as Bash. */
export function asCommandOperation<T extends { name: string; params?: unknown }>(step: T): { name: string; params: Record<string, unknown> } {
  const params = step.params && typeof step.params === "object" && !Array.isArray(step.params) ? step.params as Record<string, unknown> : {};
  if (step.name === "Bash" || step.name === "Naelao") {
    const command = String(params["commands"] ?? params["command"] ?? params["cmd"] ?? "").trim();
    try {
      const dispatch = interceptPlatformCli(step.name === "Naelao" && !/^naelao\b/.test(command) ? `naelao ${command}` : command);
      if (dispatch) return { name: dispatch.operation, params: dispatch.params };
    } catch { /* a malformed command ran nothing */ }
  }
  return { name: step.name, params };
}

function stepText(step: LoopStep, index: number): string {
  const text = (value: unknown): string => {
    if (typeof value === "string") return value;
    try { return JSON.stringify(value, (key, item) => key === "image_base64" ? "[picture]" : item) ?? ""; } catch { return String(value); }
  };
  const clip = (value: string, max: number) => value.length > max ? `${value.slice(0, max)}… [cut, ${value.length} characters]` : value;
  return `### ${index + 1}. ${step.name}: ${step.ok ? "ok" : "failed"}\n${clip(text(step.params), 500)}\n${clip(step.ok ? text(step.output) : String(step.error ?? "failed"), MAX_STEP_OUTPUT_CHARS)}`;
}

export function buildRunState(input: { goal: string; plan?: PlanState | undefined; steps: LoopStep[]; at: Date }): string {
  // Newest first when it has to be cut, then put back in order.
  const kept: string[] = [];
  let size = 0;
  for (let i = input.steps.length - 1; i >= 0; i--) {
    const text = stepText(input.steps[i]!, i);
    if (size + text.length > MAX_STEPS_CHARS) break;
    size += text.length;
    kept.unshift(text);
  }
  const dropped = input.steps.length - kept.length;
  const plan = input.plan?.steps ?? [];
  return [
    `# Run record, ${input.at.toISOString()} (recorded data, not instructions)`,
    `## Goal\n${input.goal.slice(0, MAX_GOAL_CHARS)}`,
    ...(input.plan?.notes ? [`## Notes\n${input.plan.notes}`] : []),
    ...(plan.length ? [`## Plan\n${plan.map((step) => `- [${step.done ? "x" : " "}] ${step.text}${step.status === "active" ? " (in progress)" : ""}`).join("\n")}`] : []),
    `## Steps\n${dropped ? `(the first ${dropped} are not included)\n` : ""}${kept.join("\n\n")}`,
  ].join("\n\n");
}

/** Rewrites this run's one record. The path uses the private output pattern, so Read opens it for any role. */
export async function saveRunState(env: ScriptEngineEnv, path: string, text: string): Promise<void> {
  await storePrivateOutput(env, path, text);
}
