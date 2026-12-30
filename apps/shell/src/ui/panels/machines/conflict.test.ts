import { describe, expect, it } from "vitest";
import { changeFor, lineDiff, readPreview, settled, type Versions } from "./conflict";

const text = (hash: string, content: string) => ({ hash, content });
const one: Versions = { path: "a.txt", target: text("t", "old"), worker: text("w", "new") };
const two: Versions = { path: "b.txt", target: { hash: null, content: null }, worker: { hash: "p", content: null, copyAllowed: true } };

describe("two versions of a file", () => {
  it("turns a choice into what the server checks", () => {
    expect(changeFor(one, { pick: "worker", text: "" })).toEqual({ path: "a.txt", expectedTargetHash: "t", expectedSourceHash: "w", content: "new" });
    expect(changeFor(two, { pick: "worker", text: "" })).toMatchObject({ content: null, copyFrom: "worker" });
    expect(changeFor(one, { pick: "delete", text: "x" })).toMatchObject({ content: null });
    expect(changeFor(one, { pick: "own", text: "" })).toMatchObject({ content: "" });
  });
  it("needs a choice for each file and drops one of two clashing names", () => {
    expect(settled([one], {})).toBeNull();
    expect(settled([one, two], { "a.txt": { pick: "own", text: "" }, "b.txt": { pick: "worker", text: "" } })).toBeNull();
    expect(settled([one, two], { "a.txt": { pick: "delete", text: "" }, "b.txt": { pick: "worker", text: "" } })).toHaveLength(2);
  });
  it("stops when the files moved on or cannot be read", () => {
    const preview = { path: "a.txt", target: one.target, worker: one.worker, stale: false };
    expect(readPreview(preview, "a.txt", undefined).blocked).toBeNull();
    expect(readPreview({ ...preview, stale: true }, "a.txt", undefined).blocked).toMatch(/changed again/);
    expect(readPreview(preview, "a.txt", "b.txt").blocked).toMatch(/not found/);
    expect(readPreview({ ...preview, worker: { hash: "w", content: null } }, "a.txt", undefined).blocked).toMatch(/too big/);
  });
});

describe("lineDiff", () => {
  it("shows what goes and what comes", () => {
    expect(lineDiff("a\nb\nc", "a\nx\nc")).toEqual([{ kind: "same", text: "a" }, { kind: "gone", text: "b" }, { kind: "new", text: "x" }, { kind: "same", text: "c" }]);
    expect(lineDiff("", "a")).toEqual([{ kind: "new", text: "a" }]);
  });
  it("skips far away lines", () => {
    const before = Array.from({ length: 20 }, (_, index) => `line ${index}`);
    const lines = lineDiff(before.join("\n"), [...before, "end"].join("\n"));
    expect(lines[0]).toEqual({ kind: "skip", text: "" });
    expect(lines).toHaveLength(5);
  });
  it("says nothing when nothing changed", () => expect(lineDiff("a\nb", "a\nb").every((line) => line.kind === "skip")).toBe(true));
});
