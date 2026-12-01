import { describe, expect, it } from "vitest";
import { decisionFromToolCall } from "./reasoner.js";

describe("Bash tool-call repair", () => {
  it("accepts misnamed, nested and line-array command fields", () => {
    const run = (args: Record<string, unknown>) => decisionFromToolCall({ name: "Bash", arguments: args } as never);
    expect(run({ commands: "ls" })).toEqual({ action: "run", name: "Bash", params: { commands: "ls" } });
    expect(run({ cmd: "ls", doing: "x" })).toMatchObject({ params: { commands: "ls" } });
    expect(run({ params: { commands: "pwd" } })).toMatchObject({ params: { commands: "pwd" } });
    expect(run({ script: ["echo a", "echo b"] })).toMatchObject({ params: { commands: "echo a\necho b" } });
    expect(run({ doing: "nothing" })).toBeNull();
  });
});
