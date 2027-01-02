import { describe, expect, it, vi } from "vitest";
import { ScriptToolSurface } from "./tool-surface.js";

const bucket = { list: vi.fn(async () => ({ objects: [], truncated: false })) } as unknown as R2Bucket;
const env = { scriptsBucket: bucket, spaceId: "s", agentId: "a", tenantId: "t" };

describe("planner discovery of helper operations", () => {
  it("names the helper for a worker operation the planner cannot call", async () => {
    const tools = new ScriptToolSurface(env as never, ["goal-planner", "dynamic-workflow"], { plannerScope: "space" });
    expect(tools.availableOperations()).not.toContain("workflow.status");
    await expect(tools.run("tools.describe", { name: "workflow.status" })).resolves.toMatchObject({
      ok: true, output: { ok: false, helper: "coder", error: expect.stringContaining("Delegate the step to the Coder helper") },
    });
    const search = await tools.run("tools.search", { query: "workflow status" });
    expect(search).toMatchObject({ ok: true, output: { helper_operations: expect.arrayContaining([
      expect.objectContaining({ name: "workflow.status", helper: "coder" }),
    ]) } });
  });

  it("keeps unknown and unconfigured operations unknown", async () => {
    const tools = new ScriptToolSurface(env as never, ["goal-planner"], { plannerScope: "space" });
    await expect(tools.run("tools.describe", { name: "workflow.status" })).resolves.toMatchObject({
      ok: true, output: { ok: false, error: expect.stringContaining("Unknown operation") },
    });
    const search = await tools.run("tools.search", { query: "workflow status" }) as { output: Record<string, unknown> };
    expect(search.output["helper_operations"]).toBeUndefined();
  });

  it("adds nothing outside planner scope", async () => {
    const tools = new ScriptToolSurface(env as never, ["dynamic-workflow"]);
    const search = await tools.run("tools.search", { query: "workflow status" }) as { output: Record<string, unknown> };
    expect(search.output["helper_operations"]).toBeUndefined();
  });
});

// D09.M7.1: found on staging 2026-12-27, the bot could not create a schedule in its own chat.
describe("a planner's own schedules", () => {
  it("may call every schedule operation itself", async () => {
    const { isPlannerOperationAllowed } = await import("./agent-topology.js");
    for (const scope of ["project", "space"] as const) {
      for (const operation of ["schedule.create", "schedule.update", "schedule.pause", "schedule.resume", "schedule.cancel", "schedule.list", "schedule.wake_me"]) {
        expect(isPlannerOperationAllowed(scope, operation)).toBe(true);
      }
    }
  });
});

describe("schedule approvals", () => {
  it("asks for none to list, and still asks to create or change", async () => {
    const { isReadSafeOperation } = await import("./assistant-access.js");
    expect(isReadSafeOperation("schedule.list")).toBe(true);
    for (const operation of ["schedule.create", "schedule.update", "schedule.pause", "schedule.resume", "schedule.cancel", "schedule.wake_me"]) {
      expect(isReadSafeOperation(operation)).toBe(false);
    }
  });
});

describe("partner desk operations (Part 33, 33.15)", () => {
  it("lets the bot the person talks to run them, since no helper carries them", async () => {
    const { isPlannerOperationAllowed } = await import("./agent-topology.js");
    for (const operation of ["partner.clients", "partner.invite", "partner.remove", "project.create_from_template"]) {
      expect(isPlannerOperationAllowed("project", operation)).toBe(true);
    }
    expect(isPlannerOperationAllowed("project", "project.archive")).toBe(false);
  });
});

describe("the Partner desk's commands (33.15)", () => {
  it("parses the exact commands the template gives its bot into operations the bot may run", async () => {
    const { interceptPlatformCli } = await import("./virtual-cli.js");
    const { isPlannerOperationAllowed } = await import("./agent-topology.js");
    const { PARTNER_SPACE_TEMPLATE } = await import("@naelao/agent-sdk");
    const commands = PARTNER_SPACE_TEMPLATE.projects[0]!.systemPrompt!.match(/naelao op [a-z_.]+ --params '[^']*'/g)!;
    expect(commands).toHaveLength(3);
    for (const command of commands) expect(isPlannerOperationAllowed("project", interceptPlatformCli(command)!.operation)).toBe(true);
  });

  it("takes the flag spelling a model writes, and names `naelao op` when it cannot", async () => {
    const { interceptPlatformCli } = await import("./virtual-cli.js");
    expect(interceptPlatformCli('naelao project.create_from_template --template_id client --name "Oak Bakery"'))
      .toEqual({ operation: "project.create_from_template", params: { template_id: "client", name: "Oak Bakery" } });
    expect(() => interceptPlatformCli("naelao create_from_template")).toThrow(/naelao op <operation>/);
  });
});
