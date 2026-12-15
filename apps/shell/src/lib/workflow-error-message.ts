const MESSAGES: Record<string, string> = {
  workflow_plan_step_invalid_or_ungranted:
    "Each step needs a unique ID (letters, numbers, hyphens) and a capability operation. Fill in the operation for every step to continue.",
  workflow_plan_invalid: "This workflow plan isn't valid yet. Check each step and try again.",
};

/** Turns SDK/server error codes (snake_case identifiers) into text a person can act on. */
export function describeWorkflowError(cause: unknown, fallback: string): string {
  const raw = cause instanceof Error ? cause.message : typeof cause === "string" ? cause : "";
  const known = MESSAGES[raw.trim()];
  if (known) return known;
  if (/^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/.test(raw.trim())) return fallback;
  return raw || fallback;
}
