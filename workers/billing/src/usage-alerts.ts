// P11 G1: usage alerts at 50/80/100% of a plan limit. Pure: no storage, no money movement.
// Default: alerts at 80% and 100%. Space admins may choose any subset of the allowed thresholds.

export const USAGE_ALERT_ALLOWED_THRESHOLDS = [50, 80, 100] as const;
export const DEFAULT_USAGE_ALERT_THRESHOLDS: readonly number[] = Object.freeze([80, 100]);

export interface UsageAlert {
  threshold: number;
  percent: number;
  level: "warning" | "exceeded";
}

/** Returns the reached thresholds, highest first. Unknown or zero limits never alert. */
export function evaluateUsageAlerts(input: { current: number; limit: number; thresholds: readonly number[] }): UsageAlert[] {
  if (!Number.isFinite(input.current) || !Number.isFinite(input.limit) || input.limit <= 0) return [];
  const percent = Math.floor((input.current / input.limit) * 100);
  return [...input.thresholds]
    .filter(t => percent >= t)
    .sort((a, b) => b - a)
    .map(threshold => ({ threshold, percent, level: threshold >= 100 ? "exceeded" as const : "warning" as const }));
}

/** Validates an admin-supplied threshold list. Returns null when the input is not usable. */
export function normalizeUsageAlertThresholds(input: unknown): number[] | null {
  if (input === undefined) return [...DEFAULT_USAGE_ALERT_THRESHOLDS];
  if (!Array.isArray(input) || input.length === 0) return null;
  const allowed = new Set<number>(USAGE_ALERT_ALLOWED_THRESHOLDS);
  for (const value of input) if (typeof value !== "number" || !allowed.has(value)) return null;
  return [...new Set(input as number[])].sort((a, b) => a - b);
}
