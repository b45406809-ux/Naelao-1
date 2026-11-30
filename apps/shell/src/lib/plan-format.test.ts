import { describe, expect, it } from "vitest";
import { capacityRows, formatUsd, planLetter, quoteText, readPlanLimitInfo, violationLines, windowText, type PlanOfferDto } from "./plan-format";

const offer: PlanOfferDto = {
  level: "pro_plus", name: "Pro plus", retailMonthlyUsd: 98.75, includedCredits: 5000, modelCatalog: "business", maxEffort: "high", isDefault: false,
  windowCredits: { per5h: 400, perDay: 750, perWeek: 2250 },
  capacity: { concurrentRuns: 5, workersPerRun: 6, projects: 15, seats: 2, sandboxProfile: "standard-2", alwaysOnSandboxes: 0, scheduledWorkflows: 15, phoneLines: 1, browser: true, voice: true, storageGb: 20 },
};

describe("plan-format", () => {
  it("formats money", () => {
    expect(formatUsd(29)).toBe("$29");
    expect(formatUsd(34.8)).toBe("$34.80");
  });

  it("describes an upgrade quote", () => {
    expect(quoteText({ kind: "upgrade", dueNowUsd: 12.5, creditsNow: 700, nextRenewalUsd: 79, effectiveAt: "2026-12-01T00:00:00Z" }))
      .toBe("Due now $12.50 (prorated), +700 credits now, then $79/month");
  });

  it("describes a downgrade by its date", () => {
    expect(quoteText({ kind: "downgrade", dueNowUsd: 0, creditsNow: 0, nextRenewalUsd: 29, effectiveAt: "2026-12-14T00:00:00Z" })).toContain("Changes on Dec 14, 2026");
  });

  it("lists capacities and windows for an offer with a non A-D plan id", () => {
    const rows = Object.fromEntries(capacityRows(offer));
    expect(rows["Voice"]).toBe("Included");
    expect(rows["Storage"]).toBe("20 GB");
    expect(windowText(offer.windowCredits)[0]).toBe("Up to 400 credits per 5 hours");
  });

  it("names plans by id without assuming letters", () => {
    expect(planLetter("C")).toBe("Plan C");
    expect(planLetter("pro_plus")).toBe("pro_plus");
  });

  it("turns violations into upgrade lines and reads them from bodies", () => {
    const info = readPlanLimitInfo({ error_code: "plan_limit_exceeded", violations: [{ key: "voice", requested: true, allowed: false }], upgradeTo: "C" });
    expect(info && violationLines(info)).toEqual(["Voice calling needs Plan C"]);
    expect(readPlanLimitInfo({ plan_warnings: [] })).toBeNull();
    expect(readPlanLimitInfo(null)).toBeNull();
  });
});
