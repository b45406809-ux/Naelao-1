import { t } from "./i18n/screens/shell";

const MESSAGES = {
  workflow_plan_step_invalid_or_ungranted: "shell.page.workflow.stepInvalid",
  workflow_plan_invalid: "shell.page.workflow.planInvalid",
} as const;

/** Turns SDK/server error codes (snake_case identifiers) into text a person can act on. */
export function describeWorkflowError(cause: unknown, fallback: string): string {
  const raw = cause instanceof Error ? cause.message : typeof cause === "string" ? cause : "";
  const code = raw.trim();
  if (code === "workflow_plan_step_invalid_or_ungranted" || code === "workflow_plan_invalid") return t(MESSAGES[code]);
  if (/^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/.test(raw.trim())) return fallback;
  return raw || fallback;
}
