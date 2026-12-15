import type { RehearsalStep } from "@/lib/api";

/** "stripe.create_payment" → "Stripe create payment"; a question reads as "Ask you a question". */
export function rehearsalStepTitle(step: Pick<RehearsalStep, "name" | "reason" | "params">): string {
  if (step.reason === "question") {
    const question = typeof step.params["question"] === "string" ? step.params["question"].trim() : "";
    return question ? `Ask you: ${question}` : "Ask you a question";
  }
  const words = step.name.replace(/^app\./, "").replace(/[._:/-]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").trim().toLowerCase();
  return words ? words[0]!.toUpperCase() + words.slice(1) : "An action";
}

/** The row caption from the board: "1 · ALONE" or "2 · ASKS YOU". */
export function rehearsalStepCaption(index: number, step: Pick<RehearsalStep, "mode">): string {
  return `${index + 1} · ${step.mode === "asks_you" ? "ASKS YOU" : "ALONE"}`;
}

const REASONS: Record<RehearsalStep["reason"], string> = {
  allowed: "Allowed without asking",
  read_only: "Only reads",
  needs_approval: "Needs your approval",
  always_asks: "Always asks first",
  question: "Waits for your answer",
  app_tool: "Runs in your app",
};
export function rehearsalStepReason(step: Pick<RehearsalStep, "reason">): string {
  return REASONS[step.reason] ?? "";
}
