import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  ORIGAMI_DROP_KEYS,
  OrigamiDropAvatar,
  OrigamiDropPicker,
} from "./origamiDrop";

describe("Origami Drop Bot avatar picker", () => {
  it("offers exactly the four approved ZIP shapes across its four supplied colors", () => {
    expect(ORIGAMI_DROP_KEYS).toEqual([
      "origami-drop:drop:blue",
      "origami-drop:drop:violet",
      "origami-drop:drop:teal",
      "origami-drop:drop:pink",
      "origami-drop:pebble:blue",
      "origami-drop:pebble:violet",
      "origami-drop:pebble:teal",
      "origami-drop:pebble:pink",
      "origami-drop:flame:blue",
      "origami-drop:flame:violet",
      "origami-drop:flame:teal",
      "origami-drop:flame:pink",
      "origami-drop:cloud:blue",
      "origami-drop:cloud:violet",
      "origami-drop:cloud:teal",
      "origami-drop:cloud:pink",
    ]);
    const markup = renderToStaticMarkup(
      <OrigamiDropPicker
        value="origami-drop:drop:blue"
        onChange={() => undefined}
      />
    );
    expect(markup.match(/type="radio"/g) ?? []).toHaveLength(16);
    expect(markup).toContain('aria-label="Bot avatar"');
    expect(markup).toContain("Origami drop, Blue");
    expect(markup).toContain("Folded cloud, Pink");
    expect(markup).toContain("auto-fit");
    expect(markup).toContain('checked="" value="origami-drop:drop:blue"');
  });

  it("renders the original geometry and keeps legacy Bots on the previous initials fallback", () => {
    const selected = renderToStaticMarkup(
      <OrigamiDropAvatar
        id="bot-a"
        name="Alpha"
        avatarKey="origami-drop:flame:teal"
      />
    );
    expect(selected).toContain("M52 10C58 26 78 38 78 60");
    expect(selected).toContain("#0FA39A");
    expect(selected).toContain("M52 12L47 84");
    expect(selected).toContain("prefers-reduced-motion:reduce");
    expect(
      renderToStaticMarkup(<OrigamiDropAvatar id="bot-a" name="Alpha" />)
    ).toContain(">AL</span>");
  });
});
