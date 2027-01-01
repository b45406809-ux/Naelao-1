import { describe, expect, it } from "vitest";
import { typedCommand, typedCommandReasoner } from "./typed-command.js";

const ask = (command: string, priorSteps: Array<{ name: string; params: Record<string, unknown>; ok: boolean; output?: unknown; error?: string }> = []) =>
  typedCommandReasoner(command).decide({ goal: "", level: "L4" as never, snapshot: {} as never, candidates: [], availableOperations: [], priorSteps });

describe("a command typed in the terminal", () => {
  it("is told apart from a message about money", () => {
    expect(typedCommand("$ git status")).toBe("git status");
    expect(typedCommand("$ ./run.sh\necho done")).toBe("./run.sh\necho done");
    expect(typedCommand("$ 40 is too much")).toBeUndefined();
    expect(typedCommand("please run $ ls")).toBeUndefined();
  });

  it("runs once as written, then says what happened and where", async () => {
    expect(await ask("ls")).toEqual({ action: "run", name: "Bash", params: { commands: "ls" } });
    const done = await ask("ls", [{ name: "Bash", params: { commands: "ls" }, ok: true, output: { stdout: "a.txt\n", exit_code: 0, actual_tier: 6 } }]);
    expect(done).toEqual({ action: "answer", text: "Done. It ran on the cloud computer.\n```\na.txt\n```" });
    const refused = await ask("ls", [{ name: "Bash", params: { commands: "ls" }, ok: false, error: "not allowed" }]);
    expect(refused).toMatchObject({ action: "answer", text: expect.stringContaining("not allowed") });
  });
});
