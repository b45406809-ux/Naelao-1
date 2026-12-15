import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ORIGAMI_DROP_VARIANTS } from "@/lib/origamiDrop";
import { LiveProjectAvatar } from "./LivePage";

describe("shared Project identity avatar", () => {
  const namedBot = { id: "test-bot", name: "Workflow Bot" };
  const spaceBot = { id: "space-bot", name: "Space", role: "space" as const };

  it("renders the saved Origami variant instead of initials on ordinary and Space bots", () => {
    const path = ORIGAMI_DROP_VARIANTS.find((item) => item.key === "pebble")!.path;
    for (const project of [namedBot, spaceBot]) {
      const rendered = renderToStaticMarkup(
        <LiveProjectAvatar project={{ ...project, avatar_key: "origami-drop:pebble:violet" }} />,
      );
      expect(rendered).toContain("<svg");
      expect(rendered).toContain(`d="${path}"`);
      expect(rendered).not.toContain('class="lp-avatar"');
    }
  });

  it("gives older ordinary bots a stable Origami avatar without writing anything", () => {
    const avatar = <LiveProjectAvatar project={namedBot} />;
    const rendered = renderToStaticMarkup(avatar);
    expect(rendered).toContain("<svg");
    expect(renderToStaticMarkup(avatar)).toEqual(rendered);
  });

  it("does not substitute an unrelated bot for an uncustomized Space bot or missing record", () => {
    const home = renderToStaticMarkup(<LiveProjectAvatar project={spaceBot} />);
    const missing = renderToStaticMarkup(<LiveProjectAvatar project={undefined} name="Unknown" />);
    expect(home).toContain(">S</span>");
    expect(missing).toContain(">U</span>");
    expect(home).not.toContain("<svg");
    expect(missing).not.toContain("<svg");
  });
});
