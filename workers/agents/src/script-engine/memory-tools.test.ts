import { describe, expect, it } from "vitest";
import { decisionFromToolCall, decisionTools } from "./reasoner.js";

const names = (operations?: string[]) => decisionTools(undefined, operations).map((tool) => tool.name);

// P24.09d: a shared Project run has no shell and no coordination command, so memory needs tools of its own.
describe("memory tools", () => {
  it("are offered only when memory is available and nothing else reaches it", () => {
    expect(names(["Read", "memory.remember", "memory.recall"])).toEqual(expect.arrayContaining(["Remember", "Recall"]));
    for (const operations of [undefined, ["Read"], ["Bash", "memory.remember", "memory.recall"], ["Naelao", "memory.remember"]]) {
      expect(names(operations)).not.toContain("Remember");
      expect(names(operations)).not.toContain("Recall");
    }
  });
});

describe("the file tool of a run without a shell", () => {
  it("is offered only where Write is allowed and nothing else creates files, and never overwrites", () => {
    expect(names(["Read", "Write"])).toContain("CreateFile");
    for (const operations of [undefined, ["Read"], ["Bash", "Write"], ["Naelao", "Write"]]) expect(names(operations)).not.toContain("CreateFile");
    expect(decisionFromToolCall({ name: "CreateFile", arguments: { path: "plan.txt", content: "x", expectedHash: "abc" } } as never))
      .toMatchObject({ action: "run", name: "Write", params: { path: "plan.txt", content: "x", expectedHash: null } });
  });
});
