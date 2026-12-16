import { describe, expect, it } from "vitest";
import { BOT_NAME_MAX_CHARS, normalizeBotName } from "./bot-name.js";

describe("normalizeBotName (D03.M2.1)", () => {
  it("accepts 1 to 80 characters and trims surrounding whitespace", () => {
    expect(normalizeBotName("  Support  ")).toEqual({ ok: true, name: "Support" });
    expect(normalizeBotName("a".repeat(BOT_NAME_MAX_CHARS))).toEqual({ ok: true, name: "a".repeat(BOT_NAME_MAX_CHARS) });
  });

  it("refuses an 81-character name", () => {
    expect(normalizeBotName("a".repeat(BOT_NAME_MAX_CHARS + 1))).toMatchObject({ ok: false, error_code: "invalid_bot_name" });
  });

  it("counts code points, not UTF-16 units", () => {
    const emoji = "\u{1F600}".repeat(BOT_NAME_MAX_CHARS);
    expect(normalizeBotName(emoji)).toEqual({ ok: true, name: emoji });
    expect(normalizeBotName("\u{1F600}".repeat(BOT_NAME_MAX_CHARS + 1))).toMatchObject({ ok: false });
  });

  it("normalises to NFC before counting", () => {
    const decomposed = "é";
    expect(normalizeBotName(decomposed)).toEqual({ ok: true, name: "é" });
  });

  it("refuses empty, whitespace-only and non-string names", () => {
    expect(normalizeBotName("   ")).toMatchObject({ ok: false, error_code: "invalid_bot_name" });
    expect(normalizeBotName(42)).toMatchObject({ ok: false, error_code: "invalid_bot_name" });
  });
});
