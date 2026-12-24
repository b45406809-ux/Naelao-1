import { describe, expect, it, vi } from "vitest";
import { dynamicWorkflow } from "./prebuilt/dynamic-workflow.js";
import { ScriptToolSurface } from "./tool-surface.js";

describe("P24.10 workflow.run in a shared Project reply", () => {
  it("starts only an installed extension's workflow", async () => {
    const workflowRun = vi.fn(async () => ({ queued: true }));
    const ctx = { env: { sharedProjectWorkflows: true, spaceId: "s", projectId: "bot", orchestration: { workflowRun } } } as never;
    const run = dynamicWorkflow.operations["workflow.run"]!;
    await expect(run({ name: "anything" }, ctx)).rejects.toThrow("shared_project_extension_workflow_only");
    await expect(run({ name: "anything", workflow_class: "vertical_extension" }, ctx)).rejects.toThrow("shared_project_extension_workflow_only");
    expect(workflowRun).not.toHaveBeenCalled();
  });
});

describe("P24.10 the bot's own run in a shared Project", () => {
  const operations = (sharedProjectWorkflows: boolean) => new ScriptToolSurface(
    { sharedProjectWorkflows, spaceId: "s", projectId: "bot", tenantId: "t", agentId: "a" } as never,
    ["dynamic-workflow"], { plannerScope: "project" }).availableOperations();

  it("can start a workflow itself; a planner otherwise delegates it", () => {
    expect(operations(true)).toEqual(expect.arrayContaining(["workflow.run", "workflow.extensions"]));
    expect(operations(false)).not.toContain("workflow.run");
  });
});
