import { describe, expect, it } from "vitest";
import { rowWindow } from "./row-window";

describe("a long chat's window of rows", () => {
  it("shows the newest rows, slides back, and never runs past either end", () => {
    expect(rowWindow(10, 0)).toEqual({ start: 0, end: 10, hidden: 0 });
    expect(rowWindow(1000, 0)).toEqual({ start: 960, end: 1000, hidden: 0 });
    expect(rowWindow(1000, 20)).toEqual({ start: 940, end: 980, hidden: 20 });
    expect(rowWindow(1000, 5000)).toEqual({ start: 0, end: 40, hidden: 960 });
    expect(rowWindow(1000, -20)).toEqual({ start: 960, end: 1000, hidden: 0 });
  });
});
