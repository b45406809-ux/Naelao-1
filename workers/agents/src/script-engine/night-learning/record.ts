/** What one finished run leaves for the night. Only the person's own typed words, operation names and error codes. */
import type { NightCase } from "./learn.js";

// An error's own words can come from an outside server, so only these fixed kinds are ever kept.
const KINDS = ["not_found", "not_supported", "unsupported", "invalid", "missing", "required", "too_large", "conflict"];
const kindOf = (error: string): string => KINDS.find((kind) => new RegExp(kind.replaceAll("_", "[ _-]"), "i").test(error)) ?? "failed";
const MAX_MESSAGE = 500;
// Refusals and outages are not habits a tip could fix.
const NOT_A_MISTAKE = /approv|budget|spend|quota|credit|rate_limit|unavailable|timeout|denied|forbidden|egress|air_gap|cancel/;
// Pasted material is someone else's words.
const SECRET = /\b(passwords?|passcode|pin (is|code)|otp|api key|secret|token|private key|card number|cvv)\b|\b\d{12,19}\b|\b[A-Za-z0-9_\-]{28,}\b/i;
const PASTED = /https?:\/\/|```|^>|\n>|-{3,} ?(forwarded|original) message|\nFrom: /i;

export const typedMessage = (text: string): string | null => {
  const trimmed = text.trim();
  return trimmed && trimmed.length <= MAX_MESSAGE && !PASTED.test(trimmed) && !SECRET.test(trimmed) ? trimmed : null;
};

export function failedSteps(known: ReadonlySet<string>, trace: ReadonlyArray<{ name?: string | undefined; ok?: boolean | undefined; detail?: string | undefined; error_code?: string | undefined }>): string {
  const found = new Set<string>();
  for (const step of trace) {
    // A name the model made up can carry anything, so only real operations count.
    if (step.ok !== false || !step.name || !known.has(step.name)) continue;
    const error = `${step.error_code ?? ""} ${step.detail ?? ""}`;
    if (NOT_A_MISTAKE.test(error)) continue;
    found.add(`${step.name}: ${kindOf(error)}`);
  }
  return [...found].sort().slice(0, 4).join("; ");
}

export function casesFromRun(run: {
  request: string;
  previousRequest?: string | undefined;
  ok: boolean;
  trace: Parameters<typeof failedSteps>[1];
  /** The operations that exist. */
  known: ReadonlySet<string>;
}): Array<Pick<NightCase, "kind" | "request" | "detail">> {
  const request = typedMessage(run.request);
  if (!request) return [];
  const out: Array<Pick<NightCase, "kind" | "request" | "detail">> = [];
  const failed = failedSteps(run.known, run.trace);
  if (failed) out.push({ kind: "failed", request, detail: failed });
  else if (run.ok) out.push({ kind: "ok", request, detail: "" });
  const previous = run.previousRequest ? typedMessage(run.previousRequest) : null;
  if (previous && previous !== request) out.push({ kind: "followup", request: previous, detail: request });
  return out;
}
