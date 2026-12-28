// B7 (D12.8.14): 300 long, marked-up answers through every channel's splitter. A "provider reject" is a part
// that is empty, over the provider's limit, cut through a character, or (Telegram) has unbalanced tags.
import { describe, expect, it } from "vitest";
import { CHANNEL_MAX_LENGTH, splitForChannel, toWhatsAppFormat, type OutboundChannel } from "./channel-format.js";
import { telegramText } from "./telegram-text.js";

const PIECES = ["**bold words** ", "_slant_ ", "`code` ", "\n\n", "\n- item ", "```js\nconst a = 1 < 2 && 3 > 1;\n```\n", "مرحبا بكم ", "😀👨‍👩‍👧", "https://example.com/a_b?c=1&d=2 ",
  "word ", "Sentence here. ", "x".repeat(700), "<tag> & ", "[link](https://example.com) ", "# Heading\n", "**unclosed ", "| a | b |\n"];
let seed = 7;
const next = (n: number) => { seed = (seed * 48271) % 2147483647; return seed % n; };
const answers = Array.from({ length: 300 }, () => { let text = ""; const size = 500 + next(9_000); while (text.length < size) text += PIECES[next(PIECES.length)]!; return text; });

// A long run with no spaces forces a hard cut.
answers.push("a" + "😀".repeat(5_000), "مرحبا".repeat(2_000));

const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
function unbalanced(html: string): boolean {
  const open: string[] = [];
  for (const [, close, name] of html.matchAll(/<(\/?)([a-z-]+)[^>]*>/g)) {
    if (!close) open.push(name!); else if (open.pop() !== name) return true;
  }
  return open.length > 0;
}

describe("B7 formatting fidelity", () => {
  it("produces no part a provider would reject and loses no words", () => {
    const rejects: Record<string, number> = {};
    for (const channel of ["discord", "telegram", "whatsapp", "sms", "slack"] as OutboundChannel[]) {
      for (const answer of answers) {
        const text = channel === "whatsapp" || channel === "slack" ? toWhatsAppFormat(answer) : answer;
        const parts = splitForChannel(text, channel);
        const bad = (why: string) => { rejects[`${channel}:${why}`] = (rejects[`${channel}:${why}`] ?? 0) + 1; };
        if (parts.join("").replace(/\s/g, "") !== text.replace(/\s/g, "")) bad("lost_text");
        for (const part of parts) {
          if (!part.trim()) bad("empty");
          if (part.length > CHANNEL_MAX_LENGTH[channel]) bad("too_long");
          if (lone.test(part)) bad("cut_character");
          if (channel === "telegram") { const sent = telegramText(part); if (sent.parse_mode === "HTML" && unbalanced(sent.text)) bad("unbalanced_tags"); }
        }
      }
    }
    expect(rejects).toEqual({});
  });
});
