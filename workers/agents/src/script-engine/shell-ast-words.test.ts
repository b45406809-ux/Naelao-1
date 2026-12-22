import { describe, expect, it } from "vitest";
import { shellCommandWords } from "./loop.js";
import { astCommandWords } from "./shell-ast-words.js";

describe("D14-11 command words from the executing parser", () => {
  it("finds commands wherever they are nested, with quoting removed", () => {
    const found = astCommandWords(`A=1 ma''il send "x $(api get)"; f(){ m\\ail; }; cat <(stripe list) <<E\n$(gmail h)\nE`)!;
    for (const name of ["mail", "api", "stripe", "gmail", "cat"]) expect(found.words, name).toContain(name);
    expect(found.dynamic).toBe(false);
  });
  it("says when a name is computed at run time", () => {
    expect(astCommandWords(`"$CMD" now`)!.dynamic).toBe(true);
    expect(shellCommandWords(`if true; then "$CMD" z; fi`)).toBeUndefined();
  });
  it("adds words the text scan missed, without gating read-only naelao commands", () => {
    expect(shellCommandWords("case x in x) mail send;; esac")).toContain("mail");
    expect(shellCommandWords("cat <<E\n$(mail send)\nE")).toContain("mail");
    expect(shellCommandWords("naelao web-search search --params '{}'")).not.toContain("naelao");
  });
});
