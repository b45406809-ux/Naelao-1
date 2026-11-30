import { describe, expect, it } from "vitest";
import { compileWorkflowPlan } from "@naelao/sdk/workflow";
import { describeWorkflowError } from "./workflow-error-message";

describe("describeWorkflowError", () => {
  it("maps the SDK's default empty-step error to a human message", () => {
    let thrown: unknown;
    try { compileWorkflowPlan({ schemaVersion: "1.0", steps: [{ id: "step-1", operation: "", args: {} }] }, [""]); } catch (e) { thrown = e; }
    const text = describeWorkflowError(thrown, "fallback");
    expect(text).not.toContain("workflow_plan_step_invalid_or_ungranted");
    expect(text).toMatch(/capability operation/);
  });
  it("hides unknown raw codes and keeps readable messages", () => {
    expect(describeWorkflowError(new Error("some_unknown_code"), "Couldn't save.")).toBe("Couldn't save.");
    expect(describeWorkflowError(new Error("Step “a” has invalid JSON arguments."), "x")).toBe("Step “a” has invalid JSON arguments.");
  });
});
