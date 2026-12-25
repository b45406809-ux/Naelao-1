import { describe, expect, it } from "vitest";
import { projectTasks } from "./project-tasks.js";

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
