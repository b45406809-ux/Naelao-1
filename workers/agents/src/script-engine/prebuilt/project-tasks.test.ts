import { describe, expect, it } from "vitest";
import { projectTasks } from "./project-tasks.js";
import { decisionFromToolCall, decisionTools } from "../reasoner.js";

describe("a bot's Project task board", () => {
  it("asks the board for the member who asked, and is absent outside a Project chat", async () => {
    const calls: unknown[] = [];
    const ctx = { env: { projectTasks: async (call: unknown) => { calls.push(call); return { data: [] }; } } } as never;
    await projectTasks.operations["project.tasks"]!({}, ctx);
    await projectTasks.operations["project.add_task"]!({ title: " Ship it " }, ctx);
    await projectTasks.operations["project.finish_task"]!({ task_id: "t1" }, ctx);
    expect(calls).toEqual([{ method: "GET", path: "" }, { method: "POST", path: "", body: { title: "Ship it" } }, { method: "POST", path: "/t1/done", body: {} }]);
    await expect(projectTasks.operations["project.tasks"]!({}, { env: {} } as never)).rejects.toThrow("project_tasks_only_in_a_project_chat");
  });
});

describe("a Project reply is offered the board as tools", () => {
  it("names each one only when its operation is available", () => {
    const names = (ops: string[]) => decisionTools(undefined, ops).map((tool) => tool.name).filter((name) => /Task/.test(name));
    expect(names(["project.tasks", "project.add_task", "project.finish_task"])).toEqual(["ListTasks", "AddTask", "FinishTask"]);
    expect(names(["project.tasks"])).toEqual(["ListTasks"]);
    expect(names([])).toEqual([]);
    expect(decisionFromToolCall({ name: "AddTask", arguments: { title: "x", doing: "adding" } } as never)).toMatchObject({ action: "run", name: "project.add_task" });
  });
});
