import { describe, expect, it } from "vitest";
import { appConnected, creditEstimate, resolveWorkflowTemplateJob } from "./workflow-templates";

describe("workflow templates", () => {
  it("matches connected apps by slug containment", () => {
    expect(appConnected("xero", ["xero_accounting_api"])).toBe(true);
    expect(appConnected("hubspot", ["HubSpot"])).toBe(true);
    expect(appConnected("gmail", ["hubspot"])).toBe(false);
  });

  it("prefers measured credits and falls back to the declared estimate", () => {
    expect(creditEstimate({ runs: 3, avg: 11.6 }, 10)).toEqual({ per_run: 12, measured: true, runs_measured: 3 });
    expect(creditEstimate(undefined, 10)).toEqual({ per_run: 10, measured: false, runs_measured: 0 });
    expect(creditEstimate({ runs: 0, avg: null }, null)).toEqual({ per_run: null, measured: false, runs_measured: 0 });
  });

  it("refuses ids that are not template ids without querying", async () => {
    const db = { prepare: () => { throw new Error("should not query"); } } as unknown as D1Database;
    expect(await resolveWorkflowTemplateJob(db, "../x")).toBeNull();
  });
});
