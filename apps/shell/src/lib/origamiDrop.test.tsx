import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  ORIGAMI_DROP_KEYS,
  ORIGAMI_DROP_COLORS,
  ORIGAMI_DROP_VARIANTS,
  OrigamiDropAvatar,
  OrigamiDropPicker,
} from "./origamiDrop";

describe("Origami Drop Bot avatar picker", () => {
  it("offers exactly the four approved ZIP shapes across its four supplied colors", () => {
    expect(ORIGAMI_DROP_VARIANTS.map((variant) => variant.path)).toEqual([
      "M50 12C58 28 84 40 84 60A34 28 0 0 1 16 60C16 40 42 28 50 12Z",
      "M50 20C74 20 85 36 85 56S72 84 50 84 15 76 15 56 26 20 50 20Z",
      "M52 10C58 26 78 38 78 60A28 26 0 0 1 22 60C22 46 32 38 40 30 42 40 46 44 50 44 52 32 50 20 52 10Z",
      "M30 80A17 17 0 0 1 26 48A20 20 0 0 1 58 34A18 18 0 0 1 82 54A15 15 0 0 1 72 80Z",
    ]);
    expect(ORIGAMI_DROP_COLORS.map(({ key, color }) => [key, color])).toEqual([
      ["blue", "#2F55E8"],
      ["violet", "#7B4DEB"],
      ["teal", "#0FA39A"],
      ["pink", "#E04A82"],
    ]);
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

  it("preserves the ZIP pebble crease, highlight, and family animation timings", () => {
    const pebble = renderToStaticMarkup(
      <OrigamiDropAvatar
        id="bot-a"
        name="Alpha"
        avatarKey="origami-drop:pebble:blue"
      />
    );
    expect(pebble).toContain('opacity=".22"');
    expect(pebble).toMatch(/clip-path="url\(#cp-[^)]+\)"/);
    expect(pebble).toContain("animation:naelao-drop-bob 3s ease-in-out infinite");
    expect(pebble).toContain("animation:naelao-drop-blink 3.4s linear infinite");
  });
});
