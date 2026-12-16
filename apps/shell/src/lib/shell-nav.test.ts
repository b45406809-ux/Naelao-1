import { describe, expect, it } from "vitest";
import { SHELL_WORKSPACE_NAV } from "./shell-nav";

describe("shell nav entries for help and billing (11.G4, D22.W8)", () => {
  it("links the help page", () => {
    expect(SHELL_WORKSPACE_NAV.find((item) => item.key === "help")).toMatchObject({ label: "Help", href: "help" });
  });

  it("links the billing page under settings", () => {
    expect(SHELL_WORKSPACE_NAV.find((item) => item.key === "settings/billing")).toMatchObject({ label: "Billing", href: "settings/billing" });
  });

  it("keeps every entry key unique", () => {
    const keys = SHELL_WORKSPACE_NAV.map((item) => item.key);
    expect(new Set(keys).size).toBe(keys.length);
  });
});
