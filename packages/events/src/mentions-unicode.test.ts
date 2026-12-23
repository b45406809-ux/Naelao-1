import { describe, expect, it } from "vitest";
import { parseMentions } from "./index.js";

// D04.W5: handles are any letters and digits, not only ASCII.
describe("mentions in any language", () => {
  const roster = [{ id: "a", name: "Zoë" }, { id: "b", name: "مساعد المبيعات" }, { id: "c", name: "小明" }, { id: "d", name: "Zo" }];
  it("resolves accented, Arabic and Chinese names, composed or not", () => {
    expect(parseMentions("hi @Zoë".normalize("NFD"), roster)).toEqual(["a"]);
    expect(parseMentions("@مساعد المبيعات مرحبا", roster)).toEqual(["b"]);
    expect(parseMentions("问一下 @小明 好吗", roster)).toEqual(["c"]);
  });
  it("does not match a shorter name inside a longer handle", () => {
    expect(parseMentions("@Zoé", roster)).toEqual([]);
  });
});
