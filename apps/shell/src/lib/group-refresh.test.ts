import { describe, expect, it } from "vitest";
import { mergeNewest } from "./group-refresh";

const ids = (...values: string[]) => values.map((id) => ({ id }));
describe("group chat refresh", () => {
  it("adds new messages and keeps earlier ones", () => {
    expect(mergeNewest(ids("1", "2", "3"), ids("2", "3", "4"))).toEqual(ids("1", "2", "3", "4"));
  });
  it("leaves the list alone when nothing changed", () => {
    const current = ids("1", "2");
    expect(mergeNewest(current, ids("1", "2"))).toBe(current);
    expect(mergeNewest(current, [])).toBe(current);
  });
});
