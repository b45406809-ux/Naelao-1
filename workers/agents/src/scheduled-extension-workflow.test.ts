import { beforeEach, describe, expect, it, vi } from "vitest";

const start = vi.fn(async (..._args: unknown[]) => ({ id: "run-1" }));
vi.mock("./workflows/workflow-host.js", () => ({ startDurableWorkflow: start }));
const { fireExtensionWorkflow } = await import("./scheduled-extension-workflow.js");

const on = { EXTENSION_TIMERS_ENABLED: "true" } as never;
const job = { tenantId: "t", spaceId: "s", projectId: "p", runId: "run-key", createdBy: "owner", now: 10_000_000, airGappedOnly: false,
  params: { installation_id: "i", extension_id: "ext_desk", workflow_id: "chase" } };

describe("a timed extension workflow", () => {
  beforeEach(() => start.mockClear());

  it("starts as the schedule's maker, once per firing, with only tools that need no approval", async () => {
    const response = await fireExtensionWorkflow(on, job);
    expect(response.status).toBe(200);
    const options = start.mock.calls[0]![1] as { allowedCapabilities: string[] };
    expect(options).toMatchObject({ actorId: "owner", startKey: "run-key", name: "chase", workflowClass: "vertical_extension", installationId: "i" });
    expect(options.allowedCapabilities).not.toContain("mcp.call");
  });

  it("does not start when switched off, too soon after the last run, or air gapped", async () => {
    for (const response of [await fireExtensionWorkflow({} as never, job), await fireExtensionWorkflow(on, { ...job, lastRunAt: job.now - 60_000 }),
      await fireExtensionWorkflow(on, { ...job, airGappedOnly: true })]) expect(response.status).toBe(409);
    expect((await fireExtensionWorkflow(on, { ...job, createdBy: null })).status).toBe(400);
    expect(start).not.toHaveBeenCalled();
  });

  it("reports a refusal as a failure that never started, and leaves anything else unknown", async () => {
    start.mockRejectedValueOnce(new Error("workflow_schedule_removed"));
    expect((await fireExtensionWorkflow(on, job)).status).toBe(400);
    start.mockRejectedValueOnce(new Error("network lost"));
    await expect(fireExtensionWorkflow(on, job)).rejects.toThrow("network lost");
  });
});
