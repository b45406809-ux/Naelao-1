import { describe, expect, it } from "vitest";
import { allowedProfiles, botsAtOnceLimit } from "./SpaceComputerPanel";

describe("Space computer settings", () => {
  it("offers only computer sizes the plan allows", () => {
    expect(allowedProfiles({ maxProfile: "standard-2", accounts: 3, dedicated: 1 })).toEqual(["lite", "standard-1", "standard-2"]);
  });
  it("bots at once is the lower of the plan and what the computer can run", () => {
    const limits = { maxProfile: "standard-4" as const, accounts: 6, dedicated: 3 };
    expect(botsAtOnceLimit(limits, "standard-1")).toBe(2);
    expect(botsAtOnceLimit(limits, "standard-4")).toBe(6);
    expect(botsAtOnceLimit({ ...limits, accounts: 0 }, "lite")).toBe(1);
  });
});
