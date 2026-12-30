import { describe, expect, it } from "vitest";
import type { ContainerInstallation, LiveBrowserSession, LiveRunStep, NamedTunnel } from "@/lib/api";
import { allowedProfiles, appChoices, botsAtOnceLimit, browserPollDelay, checkMachine, commandsIn, connectCommand, containersOf, forBot, isCode, machineName, machineState, pointOnScreen, recentBrowsers, reportedUsage, retentionProblem, runtimeLabel, screenGrant, screenProblem, transferState } from "./machines";

const grant = { id: "g", actorId: "me", projectId: "bot-a", expiresAt: 1, roots: [], commands: [], inference: false, screen: "control" as const };
const machine: NamedTunnel = { machineId: "m", name: "office", status: "active", ownerId: "me", heartbeatAt: 100_000, grants: [grant], hardware: { platform: "darwin", arch: "arm64", cpuCount: 8, memoryBytes: 1, capabilities: [] } };

describe("a person's own computers", () => {
  it("is online only while it keeps signing in", () => {
    expect(machineState(machine, 120_000)).toBe("online");
    expect(machineState(machine, 200_000)).toBe("offline");
    expect(machineState({ ...machine, status: "revoked" }, 120_000)).toBe("disconnected");
  });
  it("shows the screen only to its owner and only with that access", () => {
    expect(screenGrant(machine, "me", "bot-a")).toBe(grant);
    expect(screenGrant(machine, "me", "bot-b")).toBeUndefined();
    expect(screenGrant(machine, "someone", "bot-a")).toBeUndefined();
    expect(forBot(machine, "bot-b")).toBe(false);
    expect(forBot({ status: "revoked", grants: [] }, "bot-b")).toBe(true);
  });
  it("turns a typed name into one the server takes, and refuses a whole disk", () => {
    expect(machineName(" Jo’s Office Laptop ")).toBe("jo-s-office-laptop");
    expect(checkMachine("Office", "/Users/jo/Quotes")).toBeNull();
    expect(checkMachine("Office", "/")).toMatch(/one folder/);
    expect(checkMachine("Office", "C:\\")).toMatch(/one folder/);
    expect(checkMachine("Office", "Quotes")).toMatch(/full path/);
    expect(checkMachine("7", "/a")).toMatch(/short name/);
  });
  it("quotes the folder in the connect command", () => {
    const command = connectCommand("https://api.example.com/v1/", { name: "office" }, '/a "b" $HOME', true);
    expect(command).toContain("--url https://api.example.com --name office");
    expect(command).toContain('--allow-dir "/a \\"b\\" \\$HOME"');
    expect(command).toContain("--allow-control");
    expect(connectCommand("https://a", { name: "x" }, "/a", false)).not.toContain("--allow-control");
  });
  it("maps a click to the real screen and explains a refusal", () => {
    expect(pointOnScreen({ x: 60, y: 500 }, { left: 10, top: 0, width: 100, height: 100 }, { width: 1000, height: 800 })).toEqual({ x: 500, y: 799 });
    expect(screenProblem("bridge_screen_tool_missing: scrot")).toContain("scrot");
  });
});

describe("live browsers", () => {
  const row = (id: string, updated_at: number, expires_at = 9e15): LiveBrowserSession => ({ id, url: "https://a.test", title: "", engine: "chromium", control: "agent", agent_id: "a", run_id: "r", updated_at, expires_at });
  it("lists open ones from the last ten minutes, newest first", () => {
    expect(recentBrowsers([row("old", 0), row("a", 700_000), row("b", 900_000), row("gone", 900_000, 1)], 1_000_000).map((item) => item.id)).toEqual(["b", "a"]);
  });
  it("asks less often when there is nothing to ask", () => expect(browserPollDelay("unavailable")).toBeGreaterThan(browserPollDelay("ok")));
});

describe("the bots' computer", () => {
  const limits = { maxProfile: "standard-4" as const, accounts: 6, dedicated: 3 };
  it("offers only sizes the plan allows", () => expect(allowedProfiles({ ...limits, maxProfile: "standard-2" })).toEqual(["lite", "standard-1", "standard-2"]));
  it("lets in the lower of the plan and what the computer can run", () => {
    expect(botsAtOnceLimit(limits, "standard-1")).toBe(2);
    expect(botsAtOnceLimit(limits, "standard-4")).toBe(6);
    expect(botsAtOnceLimit({ ...limits, accounts: 0 }, "lite")).toBe(1);
  });
  it("names a computer nobody started", () => expect(runtimeLabel(undefined)).toBe("Not started yet"));
});

describe("commands and usage", () => {
  const step = (seq: number, more: Partial<LiveRunStep>): LiveRunStep => ({ seq, phase: "run", ts: seq, ...more });
  it("folds a call and its result into one command", () => {
    const list = commandsIn([step(1, { name: "Bash", params: { command: "npm test" } }), step(2, { name: "Bash", params: { command: "npm test" }, ok: true, duration_ms: 5, output: "24 passed" }), step(3, { name: "Read" })], "r");
    expect(list).toEqual([{ key: "r:2", command: "npm test", output: "24 passed", failed: false, active: false }]);
  });
  it("adds up only what the provider reported", () => {
    expect(reportedUsage([{ metadata: { provider_usage: { input_tokens: 10, output_tokens: 2 } } }], [step(1, { usage_source: "provider", input_tokens: 5 }), step(2, { input_tokens: 99 })])).toEqual({ input: 15, output: 2 });
    expect(reportedUsage([], [])).toBeNull();
  });
});

describe("what add-ons bring for one bot", () => {
  const add: ContainerInstallation = { instance: { instance_id: "i1", extension_id: "stock-app", instance_key: "shop", project_id: "bot-a", scope: "PROJECT_BOUND", status: "active", installed_at: "" },
    manifest: { name: "Stock", declaredPermissions: ["extension.settings.read"], capabilityRequirements: ["extension.settings.read", "extension.settings.configure"], containers: [{ id: "engine" }],
      bundle: { primitives: [{ kind: "canvas", id: "board" }, { kind: "gadget", id: "stock", businessActions: [{ id: "receive" }] }, { kind: "container", id: "engine" }] } } };
  it("lists its apps with only the rights it was given", () => {
    expect(appChoices([add], "bot-a")).toMatchObject([{ appId: "shop_board", oneBot: true, install: { id: "i1", canvasId: "board" }, actionApps: ["shop_stock"], capabilities: ["extension.settings.read"] }]);
    expect(appChoices([add], "bot-b")).toEqual([]);
  });
  it("lists each program once", () => expect(containersOf([add], "bot-a")).toEqual([{ installId: "i1", containerId: "engine", name: "Stock" }]));
});

describe("records", () => {
  it("asks for a look when a file changed on both sides", () => {
    expect(transferState({ status: "complete", publicationStatus: "conflicted" })).toBe("review");
    expect(transferState({ status: "indeterminate" })).toBe("pending");
    expect(transferState({ status: "complete", publicationStatus: "published" })).toBe("done");
  });
  it("checks how long files are kept", () => {
    expect(retentionProblem("6", "a good reason", "")).toMatch(/7 to 3650/);
    expect(retentionProblem("30", "short", "")).toMatch(/10 to 500/);
    expect(retentionProblem("30", "a good reason", "")).toBeNull();
  });
  it("knows code from other files", () => { expect(isCode("src/app.tsx")).toBe(true); expect(isCode("quotes/harbour.md")).toBe(false); });
});
