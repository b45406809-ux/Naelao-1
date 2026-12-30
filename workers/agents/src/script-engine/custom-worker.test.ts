import { PLANNER_ONLY_PREBUILTS } from "./agent-topology.js";
import { DEFAULT_NAELAO_AGENT } from "./profiles.js";
import { PREBUILT_SCRIPTS } from "./prebuilt/index.js";
import { customWorkerPrebuilts as named } from "./custom-worker.js";
import { describe, expect, it } from "vitest";
import { customWorkerPrebuilts } from "./custom-worker.js";

const operations: Record<string, Record<string, unknown>> = {
  image: { "model.ask": 1 }, "code-exec": { Bash: 1 }, "web-search": { search: 1 }, workspace: { "workspace.list": 1 },
};
const build = (...tools: string[]) => customWorkerPrebuilts(Object.keys(operations), new Set(tools), (name) => operations[name]);

describe("a worker assembled from named operations", () => {
  it("gets those operations and the shell to run them, and nothing else", () => {
    expect(build("model.ask")).toEqual(["image", "code-exec"]);
    expect(build("search")).toEqual(["web-search"]);
    expect(build("Read")).toEqual(["workspace"]);
  });
});

describe("a worker and the person's connected computer", () => {
  it("can be given the environment operations, which no planner runs itself (D16.M12)", () => {
    const configured = DEFAULT_NAELAO_AGENT.config.scripts.prebuilt.filter((name) => !PLANNER_ONLY_PREBUILTS.includes(name));
    expect(named(configured, new Set(["environment.execute", "environment.screen"]), (name) => PREBUILT_SCRIPTS[name]?.operations))
      .toContain("execution-environments");
  });
});

describe("connected-app tools asked for by name", () => {
  it("gives the connector to a worker that asks for mcp.call", () => {
    const operations = { "mcp-connector": { list_tools: 1, call: 1 }, "code-exec": { Bash: 1 } } as Record<string, Record<string, unknown>>;
    expect(customWorkerPrebuilts(Object.keys(operations), new Set(["mcp.call"]), (name) => operations[name])).toContain("mcp-connector");
  });
});
