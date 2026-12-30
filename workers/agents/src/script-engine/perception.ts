import { asCommandOperation } from "./run-state.js";
import type { LoopStep } from "./step-context.js";
const IMAGE_FIELDS = new Set(["image_base64", "screenshot", "screenshot_base64", "image_url", "image_data"]);
/** The operations a bot calls to look at something: its browser, or a connected computer's screen (D16.M12). */
export const SEE = new Set(["browser.see", "environment.screen"]);
function textOnly(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(textOnly);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => !IMAGE_FIELDS.has(key)).map(([key, entry]) => [key, textOnly(entry)]));
}
/** One explicit see result reaches exactly the next model turn. Other history stays text-only. */
export function preparePerception(steps: readonly LoopStep[]): { steps: LoopStep[]; imageUrl?: string } {
  const last = [...steps].reverse().find(step => step.name !== "system_one.loop_evaluation");
  const value = last?.output as { image_base64?: unknown; mime_type?: unknown } | undefined;
  // The operation the step ran, whether it was called by its own name or through `naelao …` in Bash or the Naelao tool.
  const operation = last ? asCommandOperation(last).name : "";
  const command = last?.params.commands ?? last?.params.command ?? last?.params.cmd;
  const see = SEE.has(operation) || operation === "image.view" || (typeof command === "string" && /(^|[;&|]\s*)naelao image view\b/.test(command));
  const image = see && last?.ok && typeof value?.image_base64 === "string" && /^image\/(png|jpeg|webp|gif)$/.test(String(value.mime_type)) && /^[A-Za-z0-9+/]*={0,2}$/.test(value.image_base64) && value.image_base64.length <= 5_592_408 ? value.image_base64 : undefined;
  // A picture that came back and is not shown leaves the model blind with nothing to say why.
  if (!image && typeof value?.image_base64 === "string") console.log(JSON.stringify({ event: "picture_not_shown", step: last?.name, operation, ok: last?.ok, bytes: value.image_base64.length }));
  return { steps: steps.map(step => ({ ...step, ...(step.output === undefined ? {} : { output: textOnly(step.output) }) })), ...(image ? { imageUrl: `data:${String(value!.mime_type)};base64,${image}` } : {}) };
}
