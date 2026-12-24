import { describe, expect, it } from "vitest";
import { decisionTools } from "./reasoner.js";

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
