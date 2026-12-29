import { describe, expect, it } from "vitest";
import { readMyFile, total } from "./data-logic";

const file = (patch: object = {}) => JSON.stringify({ export_version: "3", profile: { end_user_id: "u1" }, micro_app_archives: [{ scope: { userId: "u1", spaceId: "s1" } }, { scope: { userId: "u2", spaceId: "s1" } }, { scope: { userId: "u1", spaceId: "s2" } }, null], ...patch });

describe("reading a data file", () => {
  it("keeps only this person's app data of this Space", () => {
    const { apps, ignored } = readMyFile(file(), "u1", "s1");
    expect(apps).toHaveLength(1);
    expect(ignored).toBe(3);
  });
  it("refuses other files and other people's files", () => {
    expect(() => readMyFile("no json", "u1", "s1")).toThrow(/not a Naelao data file/);
    expect(() => readMyFile(file({ export_version: "2" }), "u1", "s1")).toThrow(/not a Naelao data file/);
    expect(() => readMyFile(file(), "u9", "s1")).toThrow(/another account/);
  });
  it("adds counts", () => { expect(total({ a: 1, b: 2 })).toBe(3); expect(total(null)).toBe(0); });
});
