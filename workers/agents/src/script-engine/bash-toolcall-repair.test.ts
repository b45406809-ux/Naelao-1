import { describe, expect, it } from "vitest";
import { coerceOperationToolCall, decisionFromToolCall } from "./reasoner.js";

describe("Bash tool-call repair", () => {
  it("accepts misnamed, nested and line-array command fields", () => {
    const run = (args: Record<string, unknown>) => decisionFromToolCall({ name: "Bash", arguments: args } as never);
    expect(run({ commands: "ls" })).toEqual({ action: "run", name: "Bash", params: { commands: "ls" } });
    expect(run({ cmd: "ls", doing: "x" })).toMatchObject({ params: { commands: "ls" } });
    expect(run({ params: { commands: "pwd" } })).toMatchObject({ params: { commands: "pwd" } });
    expect(run({ script: ["echo a", "echo b"] })).toMatchObject({ params: { commands: "echo a\necho b" } });
    for (const key of ["command", "code", "input", "line"]) {
      expect(run({ [key]: "echo alias" })).toMatchObject({ params: { commands: "echo alias" } });
    }
    expect(run({ code: ["echo first", "echo second"] })).toMatchObject({ params: { commands: "echo first\necho second" } });
    expect(run({ line: ["echo line one", "echo line two"] })).toMatchObject({ params: { commands: "echo line one\necho line two" } });
    expect(run({ doing: "nothing" })).toBeNull();
  });

  it("strips an accidental namespace from known operations and rejects unknown decision names", () => {
    expect(decisionFromToolCall({ name: "run", arguments: { name: "project-coordination:thread.create", params: { title: "x" } } } as never))
      .toEqual({ action: "run", name: "thread.create", params: { title: "x" } });
    expect(decisionFromToolCall({ name: "Mystery", arguments: {} } as never)).toBeNull();
    expect(coerceOperationToolCall({ name: "project-coordination:thread.create", arguments: { title: "x" } }))
      .toEqual({ action: "run", name: "thread.create", params: { title: "x" } });
  });
});
