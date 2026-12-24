import { describe, expect, it } from "vitest";
import { decisionTools } from "./reasoner.js";

describe("P24.10 workflow tools in a shared Project", () => {
  const planner = ["Delegate", "Naelao", "workflow.extensions", "workflow.run"];
  const names = (projectWorkflows: boolean) => decisionTools(undefined, planner, projectWorkflows).map((tool) => tool.name);

  it("gives the bot itself the workflow tools, because a helper has no Project access", () => {
    expect(names(true)).toEqual(expect.arrayContaining(["ListWorkflows", "RunWorkflow"]));
    expect(names(false)).not.toContain("RunWorkflow");
  });
});
