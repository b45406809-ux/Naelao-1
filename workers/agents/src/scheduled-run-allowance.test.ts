// D10.8.6 part 2 / D09.8.11: the AgentDO accepts a scheduled run's plan hold only when the request is a
// system scheduled wake carrying the hold the consumer made for this exact run, and settles it with the
// run's actual tokens (release when the run made no model call or was BYOK-paid).
import { describe, expect, it } from "vitest";
import { scheduledRunAllowanceHoldFromRequest, scheduledRunAllowanceSettlement } from "./scheduled-run-allowance.js";

const RUN_ID = "scheduled-job:11111111-2222-3333-4444-555555555555:474000";
const ALLOWANCE = `${RUN_ID}:allowance`;
const base = {
  runId: RUN_ID, allowanceReservationId: ALLOWANCE, trigger: "scheduled_job", serviceIdentityId: "scheduled_job:11111111-2222-3333-4444-555555555555",
  planMetered: false, tenantId: "tenant-owner-1",
};

describe("D09.8.11 the DO accepts only the consumer's hold for this run", () => {
  it("(d1) accepts the hold of a system scheduled wake for the same run", () => {
    expect(scheduledRunAllowanceHoldFromRequest(base)).toEqual({
      runId: RUN_ID, tenantId: "tenant-owner-1", reservationId: ALLOWANCE, settled: false,
    });
  });

  it("(d2) ignores a hold that names another run (no cross-run settlement)", () => {
    expect(scheduledRunAllowanceHoldFromRequest({ ...base, allowanceReservationId: "scheduled-job:other:1:allowance" })).toBeUndefined();
  });

  it("(d3) ignores a hold on a request that is not a scheduled service wake", () => {
    expect(scheduledRunAllowanceHoldFromRequest({ ...base, trigger: "blackboard_wake" })).toBeUndefined();
    expect(scheduledRunAllowanceHoldFromRequest({ ...base, serviceIdentityId: undefined })).toBeUndefined();
  });

  it("(d4) never adopts a hold for a person-metered run: the caller's own plan reservation stays the one hold", () => {
    expect(scheduledRunAllowanceHoldFromRequest({ ...base, planMetered: true })).toBeUndefined();
  });

  it("(d5) ignores a missing run id or hold id", () => {
    expect(scheduledRunAllowanceHoldFromRequest({ ...base, runId: undefined })).toBeUndefined();
    expect(scheduledRunAllowanceHoldFromRequest({ ...base, allowanceReservationId: undefined })).toBeUndefined();
  });
});

describe("D09.8.11 the held plan allowance is settled with actual usage, released when nothing was used", () => {
  it("(s1) settles with the run's actual tokens when the run made a model call on platform credit", () => {
    expect(scheduledRunAllowanceSettlement({ tokensUsed: 812, openRouterPayer: "platform" })).toBe("settle");
    expect(scheduledRunAllowanceSettlement({ tokensUsed: 812 })).toBe("settle");
  });

  it("(s2) releases when the run made no model call", () => {
    expect(scheduledRunAllowanceSettlement({ tokensUsed: 0, openRouterPayer: "platform" })).toBe("release");
  });

  it("(s3) releases when the run is paid by the owner's own key (BYOK), which never draws the plan", () => {
    expect(scheduledRunAllowanceSettlement({ tokensUsed: 812, openRouterPayer: "byok" })).toBe("release");
  });
});
