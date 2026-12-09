import { isOrigamiDropKey, ORIGAMI_DROP_KEYS, pickOrigamiDropKey, resolveOrigamiDropKey } from "@naelao/types";
import { expect, it } from "vitest";

it("reuses the picker palette for persisted defaults and old-bot fallbacks", () => {
  expect(new Set(ORIGAMI_DROP_KEYS).size).toBe(16);
  for (let i = 0; i < 40; i++) {
    expect(isOrigamiDropKey(pickOrigamiDropKey())).toBe(true);
    const id = `bot-${i}`;
    const fallback = resolveOrigamiDropKey(id);
    expect(resolveOrigamiDropKey(id, null)).toBe(fallback);
    expect(isOrigamiDropKey(fallback)).toBe(true);
  }
  expect(resolveOrigamiDropKey("bot-1", "origami-drop:pebble:violet")).toBe("origami-drop:pebble:violet");
});
