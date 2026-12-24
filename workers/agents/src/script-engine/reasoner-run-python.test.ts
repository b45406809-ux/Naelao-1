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
