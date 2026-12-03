export type WorkflowDraftFieldErrors = Record<string, { args?: string; mockResponse?: string }>;

export function validateWorkflowDraftFields(
  steps: ReadonlyArray<{ id: string; args: string; mockResponse: string }>,
): WorkflowDraftFieldErrors {
  const errors: WorkflowDraftFieldErrors = {};
  for (const step of steps) {
    const fieldErrors: { args?: string; mockResponse?: string } = {};
    let args: unknown;
    try {
      args = JSON.parse(step.args);
    } catch {
      fieldErrors.args = `Step “${step.id || "?"}” has invalid JSON arguments.`;
    }
    if (!fieldErrors.args && (!args || typeof args !== "object" || Array.isArray(args))) {
      fieldErrors.args = `Step “${step.id || "?"}” arguments must be a JSON object.`;
    }

    if (step.mockResponse.trim()) {
      try {
        JSON.parse(step.mockResponse);
      } catch {
        fieldErrors.mockResponse = `Step “${step.id || "?"}” has invalid mock output JSON.`;
      }
    }
    if (fieldErrors.args || fieldErrors.mockResponse) errors[step.id] = fieldErrors;
  }
  return errors;
}
