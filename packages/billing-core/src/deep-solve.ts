/** Spec Part 32: plan sizes for a Deep Solve run. The plan sets the size; the budget only spends inside it. */

export interface DeepSolveSize {
  /** Workers working at the same time. The planner is not counted. */
  readonly atOnce: number;
  /** Workers started over the whole run. */
  readonly perRun: number;
  /** Levels below the planner. */
  readonly levels: number;
  readonly maxMs: number;
}

const HOUR = 60 * 60 * 1000;
const BUSINESS: DeepSolveSize = { atOnce: 15, perRun: 150, levels: 3, maxMs: 4 * HOUR };

export const DEEP_SOLVE_MAX_CHILDREN = 6;
/** The smallest budget a worker may be given: 2 credits. */
export const DEEP_SOLVE_MIN_ALLOTMENT_MICROS = 20_000;
/** Share of the budget only the planner's final answer may use. */
export const DEEP_SOLVE_FINISHING_PERCENT = 15;
export const DEEP_SOLVE_DEFAULT_BUDGET_CREDITS = 100;

/** `null` means the plan does not offer Deep Solve. Takes the `entitlements` plan names. */
export function deepSolveSize(plan: string): DeepSolveSize | null {
  if (plan === "growth") return { atOnce: 6, perRun: 30, levels: 2, maxMs: HOUR };
  if (plan === "business" || plan === "enterprise") return BUSINESS;
  return null;
}
/** P32.14: the most one child of the planner, with everything below it, may be given. */
export const DEEP_SOLVE_LINE_PERCENT = 50;
