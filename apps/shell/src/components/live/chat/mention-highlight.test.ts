import { describe, expect, it } from "vitest";
import { BOT_COLORS } from "@/lib/bot-color";
import { findMentions, splitMentionText } from "./mention-highlight";

const [blue, green] = BOT_COLORS;

describe("findMentions", () => {
  it("matches whole bot names case-insensitively and prefers the longest name", () => {
    const targets = [{ name: "bot 2", color: blue }, { name: "Bot 23", color: green }];
    const text = "Hi @Bot 2, ask @bot 23 and @bot 2x and email a@b";
    expect(findMentions(text, targets).map((hit) => [text.slice(hit.start, hit.end), hit.target.color.name])).toEqual([
      ["@Bot 2", "blue"],
      ["@bot 23", "green"],
    ]);
  });
  it("splits literal user text into declarative colored mention segments", () => {
    expect(splitMentionText("Ask @Bot 23 now", [{ name: "Bot 23", color: green }])).toEqual([
      { text: "Ask " }, { text: "@Bot 23", target: { name: "Bot 23", color: green } }, { text: " now" },
    ]);
  });
});
