import { beforeEach, describe, expect, it } from "vitest";
import {
  botCanvasPrefsKey,
  readBotCanvasPrefs,
  resolveBotColor,
  writeBotCanvasPrefs,
} from "./bot-canvas-prefs";
import { botColor } from "./bot-color";

// The Shell's Vitest runs in node; a tiny window with localStorage is all this module needs.
const store = new Map<string, string>();
Object.assign(globalThis, {
  window: {
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
    },
    dispatchEvent: () => true,
  },
});

describe("bot canvas prefs", () => {
  beforeEach(() => store.clear());

  it("falls back to the id-derived colour", () => {
    expect(resolveBotColor("bot_1", readBotCanvasPrefs("bot_1"))).toEqual(
      botColor("bot_1")
    );
  });

  it("keeps a chosen colour and other surfaces' fields", () => {
    writeBotCanvasPrefs("bot_1", { color: "teal", layout: { cards: 2 } });
    writeBotCanvasPrefs("bot_1", {
      ...readBotCanvasPrefs("bot_1"),
      tabsLocked: false,
    });
    const prefs = readBotCanvasPrefs("bot_1");
    expect(prefs).toEqual({
      color: "teal",
      layout: { cards: 2 },
      tabsLocked: false,
    });
    expect(resolveBotColor("bot_1", prefs).hex).toBe("#0E7C86");
  });

  it("drops invalid values", () => {
    window.localStorage.setItem(
      botCanvasPrefsKey("bot_2"),
      JSON.stringify({ color: "pink", tabsLocked: "yes" })
    );
    expect(readBotCanvasPrefs("bot_2")).toEqual({});
  });
});
