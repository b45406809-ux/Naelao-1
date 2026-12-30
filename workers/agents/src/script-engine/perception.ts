import { interceptPlatformCli } from "./virtual-cli.js";
import type { LoopStep } from "./step-context.js";
const IMAGE_FIELDS = new Set(["image_base64", "screenshot", "screenshot_base64", "image_url", "image_data"]);
/** The operations a bot calls to look at something: its browser, or a connected computer's screen (D16.M12). */
const SEE = new Set(["browser.see", "environment.screen"]);
function textOnly(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(textOnly);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => !IMAGE_FIELDS.has(key)).map(([key, entry]) => [key, textOnly(entry)]));
}
/** A malformed command (CLI usage error) is an observation for the model, never a thrown run failure. */
function isSeeCommand(command: string): boolean {
  try {
    return SEE.has(interceptPlatformCli(command)?.operation ?? "");
  } catch {
    return false;
  }
}
/** One explicit see result reaches exactly the next model turn. Other history stays text-only. */
export function preparePerception(steps: readonly LoopStep[]): { steps: LoopStep[]; imageUrl?: string } {
  const last = [...steps].reverse().find(step => step.name !== "system_one.loop_evaluation");
  const value = last?.output as { image_base64?: unknown; mime_type?: unknown } | undefined;
  const command = last?.params.commands ?? last?.params.command ?? last?.params.cmd;
  const see = SEE.has(last?.name ?? "") || last?.name === "image.view" || (last?.name === "Bash" && typeof command === "string" && /(^|[;&|]\s*)naelao image view\b/.test(command)) || (last?.name === "Bash" && typeof command === "string" && isSeeCommand(command));
  const image = see && last?.ok && typeof value?.image_base64 === "string" && /^image\/(png|jpeg|webp|gif)$/.test(String(value.mime_type)) && /^[A-Za-z0-9+/]*={0,2}$/.test(value.image_base64) && value.image_base64.length <= 5_592_408 ? value.image_base64 : undefined;
  return { steps: steps.map(step => ({ ...step, ...(step.output === undefined ? {} : { output: textOnly(step.output) }) })), ...(image ? { imageUrl: `data:${String(value!.mime_type)};base64,${image}` } : {}) };
}
