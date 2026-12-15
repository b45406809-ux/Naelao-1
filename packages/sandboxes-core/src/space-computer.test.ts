import { describe, expect, it } from "vitest";
import {
  accountWorkingDirectory, admitSharedAccount, commandAsAccount, computerPlacement, projectAccountName, readSpaceComputerSettings,
  RUN_AS_ACCOUNT_SCRIPT,
} from "./space-computer.js";

describe("shared Space computer", () => {
  it("reads settings with safe defaults", () => {
    expect(readSpaceComputerSettings({})).toEqual({ profile: "standard-1", accounts: 1, dedicatedProjects: [] });
    expect(readSpaceComputerSettings(JSON.stringify({ productConfig: { computer: { profile: "standard-3", accounts: 4, dedicatedProjects: ["p1", "p1", "../x", 3] } } })))
      .toEqual({ profile: "standard-3", accounts: 4, dedicatedProjects: ["p1"] });
    expect(readSpaceComputerSettings({ productConfig: { computer: { profile: "huge", accounts: 0 } } })).toMatchObject({ profile: "standard-1", accounts: 1 });
    expect(readSpaceComputerSettings("not json").accounts).toBe(1);
  });
  it("projects share the Space computer unless given their own", () => {
    const settings = readSpaceComputerSettings({ productConfig: { computer: { dedicatedProjects: ["own"] } } });
    expect(computerPlacement(settings, "own")).toBe("dedicated");
    expect(computerPlacement(settings, "other")).toBe("shared");
  });
  it("each project gets its own stable account name", async () => {
    const a = await projectAccountName("t", "s", "p1"), b = await projectAccountName("t", "s", "p2");
    expect(a).toMatch(/^nb_[a-f0-9]{12}$/);
    expect(a).toBe(await projectAccountName("t", "s", "p1"));
    expect(a).not.toBe(b);
  });
  it("keeps the working directory inside the account's home folder", () => {
    expect(accountWorkingDirectory("nb_aaaaaaaaaaaa")).toBe("/home/nb_aaaaaaaaaaaa");
    expect(accountWorkingDirectory("nb_aaaaaaaaaaaa", "repo/src")).toBe("/home/nb_aaaaaaaaaaaa/repo/src");
    expect(accountWorkingDirectory("nb_aaaaaaaaaaaa", "~/x")).toBe("/home/nb_aaaaaaaaaaaa/x");
    expect(() => accountWorkingDirectory("nb_aaaaaaaaaaaa", "../nb_bbbbbbbbbbbb")).toThrow("shared_computer_cwd_outside_home");
    expect(() => accountWorkingDirectory("nb_aaaaaaaaaaaa", "/etc")).toThrow("shared_computer_cwd_outside_home");
    expect(() => accountWorkingDirectory("nb_aaaaaaaaaaaa", "/home/nb_aaaaaaaaaaaa2")).toThrow("shared_computer_cwd_outside_home");
  });
  it("wraps a command so it runs as the account, passing only named secrets", () => {
    const wrapped = commandAsAccount({ account: "nb_aaaaaaaaaaaa", command: "node", args: ["app.js"], cwd: "repo", environment: { API_KEY: "x" } });
    expect(wrapped.command).toBe("sh");
    expect(wrapped.args).toEqual(["-c", RUN_AS_ACCOUNT_SCRIPT, "naelao-account", "nb_aaaaaaaaaaaa", "/home/nb_aaaaaaaaaaaa/repo", "API_KEY", "node", "app.js"]);
    expect(wrapped.environment).toEqual({ API_KEY: "x" });
    expect(() => commandAsAccount({ account: "root", command: "id" })).toThrow("shared_computer_account_invalid");
  });
  it("admits busy accounts and new ones only below the limit", () => {
    expect(admitSharedAccount({ limit: 2, busyAccounts: ["a"], account: "b" })).toEqual({ ok: true });
    expect(admitSharedAccount({ limit: 2, busyAccounts: ["a", "b"], account: "a" })).toEqual({ ok: true });
    expect(admitSharedAccount({ limit: 2, busyAccounts: ["a", "b", "b"], account: "c" })).toEqual({ ok: false, busy: 2, limit: 2 });
  });
});
