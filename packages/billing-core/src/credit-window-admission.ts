import { MICROS_PER_CREDIT } from "./rate-card.js";

export type CreditWindow = "5h" | "day" | "week" | "cycle";

export interface CreditWindowLimit {
  window: CreditWindow;
  allowanceCredits: number;
  percentage?: number;
}

export interface CreditWindowDecision {
  allowed: boolean;
  window: CreditWindow;
  usedAllowanceMicros: number;
  requestedAllowanceMicros: number;
  requestedTopUpMicros: number;
  limitMicros: number;
  resetsAt: string | null;
}

/** Convert a plan allowance window into the shared integer micro-USD unit. */
export function creditWindowLimitMicros(input: CreditWindowLimit): number {
  if (!Number.isSafeInteger(input.allowanceCredits) || input.allowanceCredits < 1)
    throw new RangeError("allowanceCredits must be a positive safe integer");
  const percentage = input.window === "cycle" ? 100 : input.percentage;
  if (percentage === undefined || !Number.isFinite(percentage) || percentage <= 0 || percentage > 100)
    throw new RangeError("window percentage must be in (0, 100]");
  const credits = input.window === "cycle"
    ? input.allowanceCredits
    : Math.max(1, Math.floor(input.allowanceCredits * percentage / 100));
  const micros = credits * MICROS_PER_CREDIT;
  if (!Number.isSafeInteger(micros)) throw new RangeError("window limit exceeds safe micro-USD range");
  return micros;
}

/** Check only the part charged against plan allowance; top-up usage is deliberately excluded. */
export function evaluateCreditWindow(input: {
  window: CreditWindow;
  usedAllowanceMicros: number;
  requestedAllowanceMicros: number;
  requestedTopUpMicros?: number;
  limitMicros: number;
  resetsAt?: string | null;
}): CreditWindowDecision {
  const requestedTopUpMicros = input.requestedTopUpMicros ?? 0;
  for (const [name, value] of Object.entries({
    usedAllowanceMicros: input.usedAllowanceMicros,
    requestedAllowanceMicros: input.requestedAllowanceMicros,
    requestedTopUpMicros,
    limitMicros: input.limitMicros,
  })) {
    if (!Number.isSafeInteger(value) || value < 0) throw new RangeError(`${name} must be a nonnegative safe integer`);
  }
  if (!Number.isSafeInteger(input.usedAllowanceMicros + input.requestedAllowanceMicros))
    throw new RangeError("allowance window total exceeds safe micro-USD range");
  return {
    allowed: input.usedAllowanceMicros + input.requestedAllowanceMicros <= input.limitMicros,
    window: input.window,
    usedAllowanceMicros: input.usedAllowanceMicros,
    requestedAllowanceMicros: input.requestedAllowanceMicros,
    requestedTopUpMicros,
    limitMicros: input.limitMicros,
    resetsAt: input.resetsAt ?? null,
  };
}

/** Next UTC calendar midnight, the default Space billing timezone until an owner sets one. */
export function nextUtcBillingDayReset(now = new Date()): string {
  if (!Number.isFinite(now.getTime())) throw new RangeError("now must be a valid date");
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)).toISOString();
}
