import { describe, expect, it } from "vitest";
import { pickJsonPath } from "./tool-surface";

describe("pickJsonPath", () => {
  const text = JSON.stringify({ a: { b: [1, { c: "x" }] }, "k-1": 2 });
  it("answers simple jq paths over saved JSON output", () => {
    expect(pickJsonPath(text, ".")).toEqual({ ok: true, value: JSON.parse(text) });
    expect(pickJsonPath(text, ".a.b[1].c")).toEqual({ ok: true, value: "x" });
    expect(pickJsonPath(text, '.["k-1"]')).toEqual({ ok: true, value: 2 });
    expect(pickJsonPath(text, ".a.missing")).toEqual({ ok: true, value: null });
  });
  it("declines non-JSON text and real jq programs", () => {
    expect(pickJsonPath("plain", ".a")).toEqual({ ok: false });
    expect(pickJsonPath(text, ".a | keys")).toEqual({ ok: false });
  });
});
