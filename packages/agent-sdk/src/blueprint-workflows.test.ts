import { describe, expect, it } from "vitest";
import { blueprintScheduledJobs } from "./templates/business-bots.js";
import { attachBlueprintWorkflows, validateBlueprintRequiredApps } from "./blueprint-workflows.js";

const blueprint = { projects: [{ id: "bot-1", name: "Books", kind: "custom" as const, templateMode: "custom" as const, viewports: {}, systemPrompt: "",
  initialTasks: [], starterFiles: [] }] };
const gmail = { app: "gmail", access: "read", purpose: "Find receipts", required: true };

describe("blueprint required apps", () => {
  it("accepts names and access only", () => expect(validateBlueprintRequiredApps([gmail])).toEqual([gmail]));
  it.each([
    [[{ ...gmail, token: "x" }]], [[{ ...gmail, connectionId: "c1" }]], [[{ ...gmail, account: "a@b.co" }]], [[gmail, gmail]],
    [[{ ...gmail, access: "admin" }]], [[{ ...gmail, app: "../x" }]], ["gmail"], [Array.from({ length: 21 }, (_, i) => ({ ...gmail, app: `app${i}` }))],
  ])("refuses %j", input => expect(() => validateBlueprintRequiredApps(input)).toThrow("blueprint_required_apps_invalid"));
});

describe("blueprint workflows", () => {
  const source = { projectId: "bot-1", name: "Monthly close", cron: "0 9 1 * *", tz: "Africa/Lagos", goal: "Draft the month's summary.",
    approved_actions_json: "[\"mcp.call\"]", params: "{\"secret\":1}", outbound: "x" };

  it("copies only the name, time and instruction, and leaves the source alone", () => {
    const next = attachBlueprintWorkflows(blueprint, [source]);
    expect(next.projects[0]!.scheduledJobs).toEqual([{ id: "workflow-1", name: "Monthly close", cron: "0 9 1 * *", tz: "Africa/Lagos",
      goal: "Draft the month's summary." }]);
    expect(blueprintScheduledJobs(next.projects[0]!)).toHaveLength(1);
    expect(blueprint.projects[0]).not.toHaveProperty("scheduledJobs");
  });

  it("refuses a workflow whose bot is not in the template, and more than ten per bot", () => {
    expect(() => attachBlueprintWorkflows(blueprint, [{ ...source, projectId: "other" }])).toThrow("blueprint_workflow_project_not_selected");
    expect(() => attachBlueprintWorkflows(blueprint, Array.from({ length: 11 }, () => source))).toThrow("blueprint_workflow_limit");
  });
});
