import type { BrowserObservation, BrowserScopedAction } from "@naelao/agent-sdk";

type Seen = BrowserObservation["elements"][number];
export type Step = Record<string, unknown>;
const SECRET = /password|passcode|one.?time|otp|verification|security.?code|recovery.?code/i;
const MAX = 31;

/** What to ask the page to do with the chosen field or button. */
export const actionFor = (item: Seen): "type" | "select" | "click" => item.permittedActions.includes("type") ? "type" : item.permittedActions.includes("select") ? "select" : "click";

/** Adds one shown step to a recording. Typed words become blanks to fill in; a secret stops the recording and is never kept. */
export function addStep(steps: Step[], action: BrowserScopedAction, item: Seen | undefined): { steps: Step[]; stop: boolean } {
  if (!item || action.type === "scroll" || steps.length >= MAX) return { steps, stop: false };
  const typed = action.type === "type" || action.type === "select";
  if (typed && SECRET.test(item.name)) return { steps, stop: true };
  return { steps: [...steps, { type: action.type, target: { role: item.role, name: item.name }, ...(typed ? { parameter: `input_${steps.length}` } : {}) }], stop: false };
}
