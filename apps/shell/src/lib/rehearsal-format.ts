import { t as st } from "@/lib/i18n/screens/words";
import type { RehearsalStep } from "@/lib/api";

/** "stripe.create_payment" → "Stripe create payment"; a question reads as "Ask you a question". */
export function rehearsalStepTitle(step: Pick<RehearsalStep, "name" | "reason" | "params">): string {
  if (step.reason === "question") {
    const question = typeof step.params["question"] === "string" ? step.params["question"].trim() : "";
    return question ? st("words.reh.askYouThis", { question }) : st("words.reh.askYou");
  }
  const words = step.name.replace(/^app\./, "").replace(/[._:/-]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").trim().toLowerCase();
  return words ? words[0]!.toUpperCase() + words.slice(1) : st("words.reh.action");
}

/** The row caption from the board: "1 · ALONE" or "2 · ASKS YOU". */
export function rehearsalStepCaption(index: number, step: Pick<RehearsalStep, "mode">): string {
  return `${index + 1} · ${step.mode === "asks_you" ? "ASKS YOU" : "ALONE"}`;
}

const REASONS = {
  allowed: "words.reh.allowed",
  read_only: "words.reh.readOnly",
  needs_approval: "words.reh.needsApproval",
  always_asks: "words.reh.alwaysAsks",
  question: "words.reh.waits",
  app_tool: "words.reh.inApp",
} as const satisfies Record<RehearsalStep["reason"], string>;
export function rehearsalStepReason(step: Pick<RehearsalStep, "reason">): string {
  const key = REASONS[step.reason];
  return key ? st(key) : "";
}
