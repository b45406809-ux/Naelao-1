/** What one finished run leaves for the night. Only the person's own typed words, operation names and error codes. */
import type { NightCase } from "./learn.js";

const OPERATION = /^[a-zA-Z][a-zA-Z0-9_.-]{0,60}$/;
const CODE = /^[a-z][a-z0-9]*(_[a-z0-9]+)+/;
const MAX_MESSAGE = 500;
// Refusals and outages are not habits a tip could fix.
const NOT_A_MISTAKE = /approv|budget|spend|quota|credit|rate_limit|unavailable|timeout|denied|forbidden|egress|air_gap|cancel/;
// Pasted material is someone else's words.
const PASTED = /https?:\/\/|```|^>|\n>|-{3,} ?(forwarded|original) message|\nFrom: /i;

export const typedMessage = (text: string): string | null => {
  const trimmed = text.trim();
  return trimmed && trimmed.length <= MAX_MESSAGE && !PASTED.test(trimmed) ? trimmed : null;
};

export function failedSteps(trace: ReadonlyArray<{ name?: string | undefined; ok?: boolean | undefined; detail?: string | undefined; error_code?: string | undefined }>): string {
  const found = new Set<string>();
  for (const step of trace) {
    if (step.ok !== false || !step.name || !OPERATION.test(step.name)) continue;
    const code = step.error_code ?? CODE.exec(step.detail ?? "")?.[0] ?? "failed";
    if (NOT_A_MISTAKE.test(code)) continue;
    found.add(`${step.name}: ${/^[a-z0-9_]{1,60}$/.test(code) ? code : "failed"}`);
  }
  return [...found].sort().slice(0, 4).join("; ");
}

export function casesFromRun(run: {
  request: string;
  previousRequest?: string | undefined;
  ok: boolean;
  trace: Parameters<typeof failedSteps>[0];
}): Array<Pick<NightCase, "kind" | "request" | "detail">> {
  const request = typedMessage(run.request);
  if (!request) return [];
  const out: Array<Pick<NightCase, "kind" | "request" | "detail">> = [];
  const failed = failedSteps(run.trace);
  if (failed) out.push({ kind: "failed", request, detail: failed });
  else if (run.ok) out.push({ kind: "ok", request, detail: "" });
  const previous = run.previousRequest ? typedMessage(run.previousRequest) : null;
  if (previous && previous !== request) out.push({ kind: "followup", request: previous, detail: request });
  return out;
}
