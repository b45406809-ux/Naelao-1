import { describe, expect, it } from "vitest";
import { parseTasks, taskDependencies } from "./goal-planner.js";

describe("taskDependencies", () => {
  it("reads dependencies and the aliases models use", () => {
    expect(taskDependencies({ dependencies: ["a"] })).toEqual(["a"]);
    expect(taskDependencies({ depends_on: ["research"] })).toEqual(["research"]);
    expect(taskDependencies({ dependsOn: ["x", "y"] })).toEqual(["x", "y"]);
    expect(taskDependencies({ deps: "a, b" })).toEqual(["a", "b"]);
    expect(taskDependencies({})).toEqual([]);
  });
});

describe("parseTasks", () => {
  it("keeps depends_on ordering and briefs roster roles like goal delegate does", () => {
    const tasks = parseTasks([
      { id: "research", assigned_role: "researcher", description: "Find 3 Paris stops open tomorrow", file_paths: [] },
      { id: "write", assigned_role: "writer", description: "Write tour.md from the research", depends_on: ["research"], file_paths: ["tour.md"] },
    ], 50_000, false);
    expect(tasks[1]!.dependencies).toEqual(["research"]);
    expect(tasks[0]!.subtask_spec).toMatch(/^You are the Researcher worker\./);
    expect(tasks[0]!.subtask_spec).toContain("Search before you answer");
    expect(tasks[0]!.subtask_spec).toContain("Task: Find 3 Paris stops open tomorrow");
    expect(tasks[1]!.subtask_spec).toContain("write the complete file with Write");
    expect(tasks[0]!.title).toBe("Find 3 Paris stops open tomorrow");
  });
});
