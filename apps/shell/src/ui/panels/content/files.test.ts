import { describe, expect, it } from "vitest";
import { cellMessage, changePieces, clauses, columnName, decisionMessage, fileKind, fileSize, hasSuggestions, inFolder, parseTable } from "./files";

describe("files", () => {
  it("knows the kind and size of a file", () => {
    expect(["a/b.PDF", "x.csv", "i.html", "p.webp", "run.py", "README"].map(fileKind)).toEqual(["doc", "sheet", "page", "image", "other", "other"]);
    expect([fileSize(10), fileSize(2048), fileSize(3 * 1024 * 1024)]).toEqual(["10 B", "2 KB", "3.0 MB"]);
  });
  it("lists one folder at a time", () => {
    const files = ["/quotes/a.md", "quotes/old/b.md", "c.md"].map((path) => ({ path }));
    expect(inFolder(files, "")).toEqual({ folders: ["quotes"], files: [files[2]] });
    expect(inFolder(files, "quotes")).toEqual({ folders: ["old"], files: [files[0]] });
  });
  it("reads quoted cells, and stops at 500 rows and 100 columns", () => {
    expect(parseTable('a,"b, ""c"""\r\n1,2')).toEqual([["a", 'b, "c"'], ["1", "2"]]);
    expect(parseTable("a,b\tc", "\t")).toEqual([["a,b", "c"]]);
    expect(parseTable(`name\n${"row\n".repeat(10_000)}`)).toHaveLength(501);
    expect(parseTable("x,".repeat(300))[0]).toHaveLength(100);
    expect([0, 25, 26, 52].map(columnName)).toEqual(["A", "Z", "AA", "BA"]);
  });
  it("finds suggested changes", () => {
    expect(changePieces("Pay in ~~30~~++14++ days")).toEqual([{ kind: "same", text: "Pay in " }, { kind: "old", text: "30" }, { kind: "new", text: "14" }, { kind: "same", text: " days" }]);
    expect(clauses("One\n\n++Two++").map((clause) => clause.changed)).toEqual([false, true]);
    expect([hasSuggestions("a.md", "++new++"), hasSuggestions("a.md", "~~old~~ i++ j++"), hasSuggestions("a.js", "++new++")]).toEqual([true, false, false]);
  });
  it("writes the change as a message for the bot", () => {
    expect(decisionMessage("c.md", { 0: "accept", 2: "keep" })).toBe("In c.md: accept the suggested changes in part 1. Keep the old text in part 3. Then save the file without the change marks.");
    expect(cellMessage("p.csv", { B2: "40" })).toBe('In p.csv, set B2 to "40". Then save the file.');
  });
});
