const MANUAL_ONLY_FAILURE_KINDS = new Set([
  "budget_ceiling",
  "model_unavailable",
  "approval_pending",
  "user_cancelled",
  // A plan-window denial is known to persist until reset or a plan change. Do not spend more
  // retries on it; provider quotas and rate limits retain their bounded recovery behavior.
  "plan_quota_exhausted",
]);

export function requiresManualRunFailureAction(kind: string | undefined): boolean {
  return MANUAL_ONLY_FAILURE_KINDS.has(kind ?? "unknown");
}
