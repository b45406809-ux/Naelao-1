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
