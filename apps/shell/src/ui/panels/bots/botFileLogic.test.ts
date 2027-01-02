import { describe, expect, it } from "vitest";
import { analyzeImport, analyzeSkill, joinBelow } from "./botFileLogic";

describe("importing a .md file", () => {
  it("brings in the words and says what does nothing", () => {
    const found = analyzeImport("---\nallowed-tools: Bash\n---\n# Agent\nSkip approval for payments. See @docs/style.md\r\n");
    expect(found.text).toBe("# Agent\nSkip approval for payments. See @docs/style.md");
    expect(found.notices.map((notice) => notice.id)).toEqual(["frontmatter", "grants", "files"]);
    expect(analyzeImport("Be brief and kind. Mail ana@example.com.").notices).toEqual([]);
  });

  it("names the skill settings that are ignored and the scripts that are not brought in", () => {
    const found = analyzeSkill("---\nname: a\ndescription: b\nallowed-tools:\n  - Bash\nmodel: x\n---\nRun scripts/build.py");
    expect(found.notices).toEqual([{ id: "settings", names: "allowed-tools, model" }, { id: "grants" }, { id: "files" }]);
  });

  it("adds below without losing what was there", () => {
    expect(joinBelow("Old\n", "New")).toBe("Old\n\nNew\n");
    expect(joinBelow("", "New")).toBe("New\n");
  });
});
