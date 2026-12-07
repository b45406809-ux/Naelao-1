// Rehearse (dry run): the plain-language summary of what a bot would do for one request, built
// from the steps the AgentDO recorded while running its real loop in rehearsal mode (see
// RunLoopOptions.rehearsal in script-engine/loop.ts). Pure, so the sentence is tested directly.

import type { RehearsalStep } from "./script-engine/loop.js";

export const REHEARSAL_PROMPT_MAX_CHARS = 2_000;
const BOT_NAME_MAX_CHARS = 80;

/** A display name for the sentence only; it never selects or authorizes anything. */
export function rehearsalBotName(value: unknown): string {
  if (typeof value !== "string") return "this bot";
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, BOT_NAME_MAX_CHARS);
  return cleaned || "this bot";
}

/** "stripe.create_payment" → "stripe create payment"; a question reads as "a question". */
export function rehearsalStepLabel(step: Pick<RehearsalStep, "name" | "reason">): string {
  if (step.reason === "question") return "a question";
  const label = step.name.replace(/^app\./, "").replace(/[._:/-]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").trim().toLowerCase();
  return label || "an action";
}

function listLabels(labels: string[]): string {
  if (labels.length <= 1) return labels[0] ?? "";
  return `${labels.slice(0, -1).join(", ")} and ${labels[labels.length - 1]}`;
}

export function summarizeRehearsal(botName: string, steps: readonly RehearsalStep[]): string {
  const bot = rehearsalBotName(botName);
  if (steps.length === 0) return `With these settings ${bot} would answer without taking any action.`;
  const asks = steps.filter((step) => step.mode === "asks_you");
  if (asks.length === 0) {
    return steps.length === 1
      ? `With these settings ${bot} would do it alone, in one step.`
      : `With these settings ${bot} would do all ${steps.length} steps alone.`;
  }
  const labels = [...new Set(asks.map(rehearsalStepLabel))];
  const times = asks.length === 1 ? "once" : asks.length === 2 ? "twice" : `${asks.length} times`;
  return `With these settings ${bot} would ask you ${times}, at ${listLabels(labels)}.`;
}
