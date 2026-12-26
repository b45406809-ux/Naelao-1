/** P24.09c: the accounts connected for this shared Project. The Project is checked again on every call, so a
 *  disconnected account or a lowered grant stops working at once. */
import type { PrebuiltScript, PrebuiltOpContext } from "./index.js";

function apps(ctx: PrebuiltOpContext) {
  if (!ctx.env.projectApps) throw new Error("project_apps_only_in_a_project_chat");
  return ctx.env.projectApps;
}

function text(args: Record<string, unknown>, name: string): string {
  const value = args[name];
  if (typeof value !== "string" || !value.trim()) throw new Error(`'${name}' (string) is required`);
  return value.trim();
}

export const projectApps: PrebuiltScript = {
  name: "project-apps",
  description: "Use the accounts connected for this Project (Gmail, Notion and so on).",
  domain: "orchestration",
  requires_tier: 1,
  paramHints: {
    "project.apps": "no parameters; returns the connected apps",
    "project.app_tools": "app (string, from project.apps), search (string, optional); returns the app's actions and their arguments",
    "project.app_call": "app (string), tool (string, from project.app_tools), arguments (object)",
  },
  operations: {
    async "project.apps"(_args, ctx: PrebuiltOpContext) { return apps(ctx)({ op: "list" }); },
    async "project.app_tools"(args, ctx: PrebuiltOpContext) {
      return apps(ctx)({ op: "tools", app: text(args, "app"), ...(typeof args["search"] === "string" ? { search: args["search"] } : {}) });
    },
    async "project.app_call"(args, ctx: PrebuiltOpContext) {
      let input = args["arguments"];
      if (typeof input === "string") input = JSON.parse(input || "{}");
      if (input !== undefined && (typeof input !== "object" || input === null || Array.isArray(input))) throw new Error("'arguments' must be an object");
      return apps(ctx)({ op: "call", app: text(args, "app"), tool: text(args, "tool"), arguments: (input ?? {}) as Record<string, unknown> });
    },
  },
};
