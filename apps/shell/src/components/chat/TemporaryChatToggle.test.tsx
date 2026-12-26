import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TemporaryChatToggle } from "./TemporaryChatToggle";

const html = (on: boolean, started: boolean) => renderToStaticMarkup(<TemporaryChatToggle on={on} started={started} onChange={() => {}} />);

describe("temporary chat switch", () => {
  it("is offered before the first message and only labels a temporary chat after it", () => {
    expect(html(false, false)).toContain("checkbox");
    expect(html(true, true)).toContain("memory off");
    expect(html(true, true)).not.toContain("checkbox");
    expect(html(false, true)).toBe("");
  });
});
