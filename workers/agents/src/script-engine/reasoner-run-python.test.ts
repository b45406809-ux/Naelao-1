import { describe, expect, it } from "vitest";
import { decisionTools } from "./reasoner.js";

describe("running code where there is no shell", () => {
  it("has its own tool only then", () => {
    const names = (operations: string[]) => decisionTools(undefined, operations).map((tool) => tool.name);
    expect(names(["Read", "code.execute_python"])).toContain("RunPython");
    expect(names(["Bash", "code.execute_python"])).not.toContain("RunPython");
    expect(names(["Read"])).not.toContain("RunPython");
  });
});

describe("a voice answer where there is no shell", () => {
  it("has its own tool; a shell uses the shell", () => {
    const names = (operations: string[]) => decisionTools(undefined, operations).map((tool) => tool.name);
    expect(names(["audio.speak"])).toContain("Speak");
    expect(names(["Bash", "audio.speak"])).not.toContain("Speak");
  });
});

describe("workflows from a shared Project reply", () => {
  it("has tools only where there is no shell, and always runs an installed extension's workflow", () => {
    const names = (operations: string[]) => decisionTools(undefined, operations).map((tool) => tool.name);
    expect(names(["workflow.run", "workflow.extensions"])).toEqual(expect.arrayContaining(["ListWorkflows", "RunWorkflow"]));
    expect(names(["Bash", "workflow.run"])).not.toContain("RunWorkflow");
    expect(names(["Read"])).not.toContain("RunWorkflow");
  });
});
