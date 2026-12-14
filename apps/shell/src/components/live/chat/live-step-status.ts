/**
 * The status line beside the working dot: "<bot> is thinking" before any plan step exists, then
 * "<bot> · <latest step label> · step N". Step labels are past-tense receipts ("Ran Delegate",
 * "Chose approach: L4"), so they are never prefixed with "is" — that read "is ran Delegate".
 */
export function liveStepStatus(labels: readonly string[]): string {
  const current = labels.at(-1)?.trim();
  if (!current) return "is thinking";
  return `· ${current} · step ${labels.length}`;
}
