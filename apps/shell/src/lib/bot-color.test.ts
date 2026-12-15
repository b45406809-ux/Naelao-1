import { describe, expect, it } from "vitest";
import { BOT_COLORS, botColor, botColorByName, initialOf } from "./bot-color";

describe("bot colours", () => {
  it("gives a bot the same colour every time", () => {
    expect(botColor("bot_123")).toEqual(botColor("bot_123"));
    expect(BOT_COLORS).toContainEqual(botColor("bot_123"));
  });
  it("falls back safely without an id", () => {
    expect(BOT_COLORS).toContainEqual(botColor(undefined));
  });
  it("finds a colour by name and builds initials", () => {
    expect(botColorByName("teal")?.hex).toBe("#0E7C86");
    expect(botColorByName("pink")).toBeUndefined();
    expect(initialOf(" iva")).toBe("I");
    expect(initialOf("")).toBe("?");
  });
});
