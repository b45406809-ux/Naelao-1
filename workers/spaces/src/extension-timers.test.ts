import { beforeEach, describe, expect, it, vi } from "vitest";

const limit = vi.fn(async (..._args: unknown[]) => null as null | { allowed: boolean; message?: string });
const insert = vi.fn(async (..._args: unknown[]) => true);
const revise = vi.fn(async (..._args: unknown[]) => "rev-1");
vi.mock("@naelao/http", () => ({ planLimitCheck: limit }));
vi.mock("./scheduled-job-dao.js", () => ({ insertScheduledJobRow: insert }));
vi.mock("./routes/scheduled-job-revisions.js", () => ({ recordInitialScheduledJobRevision: revise }));
const { ensureExtensionTimers } = await import("./extension-timers.js");

const env = (existing: unknown = null) => ({ PLATFORM_SECRET: "s", PLATFORM_DB: { prepare: () => ({ bind: () => ({ first: async () => existing }) }) } }) as never;
const input = { tenantId: "t", spaceId: "s", projectId: "p", installationId: "i", userId: "owner", manifest: { id: "ext_desk", bundle: { primitives: [
  { kind: "workflow", id: "chase", schedule: "0 * * * *" }, { kind: "workflow", id: "manual" },
] } } as never };

describe("schedules for timed workflows", () => {
  beforeEach(() => { limit.mockClear(); insert.mockClear(); revise.mockClear(); });

  it("creates one model-free schedule per timed workflow, owned by the installer", async () => {
    const results = await ensureExtensionTimers(env(), input);
    expect(results).toMatchObject([{ workflow_id: "chase", status: "scheduled" }]);
    expect(insert.mock.calls[0]![1]).toMatchObject({ scriptName: "extension.workflow", goal: null, cronExpression: "0 * * * *",
      createdByUserId: "owner", approvedActionsJson: "[]", maxRunCredits: 0 });
  });

  it("stops at the plan's schedule limit and leaves an existing schedule alone", async () => {
    limit.mockResolvedValueOnce({ allowed: false, message: "Schedule limit reached" });
    expect(await ensureExtensionTimers(env(), input)).toMatchObject([{ status: "plan_limit", message: "Schedule limit reached" }]);
    await ensureExtensionTimers(env({ found: 1 }), input);
    expect(insert).not.toHaveBeenCalled();
  });
});
