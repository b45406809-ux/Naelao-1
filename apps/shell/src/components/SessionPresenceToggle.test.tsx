import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SessionPresenceToggle } from "./SessionPresenceToggle";

describe("private chat presence switch", () => {
  const render = (checked: boolean, saving = false) =>
    renderToStaticMarkup(<SessionPresenceToggle botName="Ada" checked={checked} saving={saving} onChange={() => undefined} />);

  it("says what others see when off and when on", () => {
    expect(render(false)).toContain("Off: other members see nothing about private chats with Ada.");
    expect(render(false)).not.toContain("checked=\"\"");
    const on = render(true);
    expect(on).toContain("checked=\"\"");
    expect(on).toContain("They never see what was asked or whose chat it is.");
  });

  it("is disabled while saving", () => {
    expect(render(true, true)).toContain("disabled=\"\"");
    expect(render(true, true)).toContain("Saving…");
  });
});
