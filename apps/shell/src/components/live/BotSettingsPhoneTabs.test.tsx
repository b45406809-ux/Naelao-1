import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BotSettingsPhoneTabs } from "./BotSettingsPhoneTabs";

describe("BotSettingsPhoneTabs", () => {
  it("offers Overview, Groups and Pay with Overview selected", () => {
    const html = renderToStaticMarkup(<BotSettingsPhoneTabs />);
    expect(html.match(/role="tab"/g)).toHaveLength(3);
    expect(html).toMatch(/aria-selected="true" class="is-active">Overview</);
    expect(html).toContain(">Groups<");
    expect(html).toContain(">Pay<");
  });
});
