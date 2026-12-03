import { describe, expect, it } from "vitest";
import { validateWorkflowDraftFields } from "./workflow-draft-validation";

const step = (patch: Partial<{ id: string; args: string; mockResponse: string }> = {}) => ({
  id: "step-1",
  args: "{}",
  mockResponse: "{}",
  ...patch,
});

describe("validateWorkflowDraftFields", () => {
  it("returns a field-specific message for malformed arguments and non-object JSON", () => {
    expect(validateWorkflowDraftFields([step({ args: "{bad json" })])).toEqual({
      "step-1": { args: "Step “step-1” has invalid JSON arguments." },
    });
    expect(validateWorkflowDraftFields([step({ args: "[]" })])).toEqual({
      "step-1": { args: "Step “step-1” arguments must be a JSON object." },
    });
  });

  it("identifies malformed mock output without invalidating the workflow arguments", () => {
    expect(validateWorkflowDraftFields([step({ mockResponse: "{bad json" })])).toEqual({
      "step-1": { mockResponse: "Step “step-1” has invalid mock output JSON." },
    });
  });

  it("allows an empty mock output and clears errors when fields are corrected", () => {
    expect(validateWorkflowDraftFields([step({ mockResponse: "  " })])).toEqual({});
    expect(validateWorkflowDraftFields([step({ args: "{\"ok\":true}", mockResponse: "{\"done\":true}" })])).toEqual({});
  });
});
