/** P24.14: a shared Project's task board, for the bot replying in it. It acts for the member who asked, so the Space
 *  checks that person's membership on every call. */
import type { PrebuiltScript, PrebuiltOpContext } from "./index.js";

function board(ctx: PrebuiltOpContext) {
  if (!ctx.env.projectTasks) throw new Error("project_tasks_only_in_a_project_chat");
  return ctx.env.projectTasks;
}

function text(args: Record<string, unknown>, name: string): string {
  const value = args[name];
  if (typeof value !== "string" || !value.trim()) throw new Error(`'${name}' (string) is required`);
  return value.trim();
}

export const projectTasks: PrebuiltScript = {
  name: "project-tasks",
  description: "Read and update this Project's task board, which its members see on the Project page.",
  domain: "orchestration",
  requires_tier: 1,
  paramHints: {
    "project.tasks": "no parameters; returns each task's task_id, title and status",
    "project.add_task": "title (string, up to 160 characters)",
    "project.finish_task": "task_id (string, from project.tasks)",
  },
  operations: {
    async "project.tasks"(_args, ctx: PrebuiltOpContext) { return board(ctx)({ method: "GET", path: "" }); },
    async "project.add_task"(args, ctx: PrebuiltOpContext) { return board(ctx)({ method: "POST", path: "", body: { title: text(args, "title") } }); },
    async "project.finish_task"(args, ctx: PrebuiltOpContext) { return board(ctx)({ method: "POST", path: `/${encodeURIComponent(text(args, "task_id"))}/done`, body: {} }); },
  },
};
