import { describe, expect, it } from "vitest";
import { applyAnswerDelta, resolveFinalAnswer } from "./stream-render";

describe("stream-render", () => {
  it("accumulates deltas and prefers the stored final answer", () => {
    let live = "";
    live = applyAnswerDelta(live, { content: "Hel", offset: 0 });
    live = applyAnswerDelta(live, { content: "lo", offset: 3 });
    expect(live).toBe("Hello");
    expect(resolveFinalAnswer("Hello!", live)).toBe("Hello!");
    expect(resolveFinalAnswer(undefined, live)).toBe("Hello");
  });
  it("is idempotent on a redelivered frame and appends without an offset", () => {
    expect(applyAnswerDelta("Hello", { content: "lo", offset: 3 })).toBe("Hello");
    expect(applyAnswerDelta("Hi", { content: "!" })).toBe("Hi!");
  });
  it("ignores a frame that skips ahead of what is held", () => {
    expect(applyAnswerDelta("Hi", { content: "x", offset: 9 })).toBe("Hi");
  });
});
