import { describe, expect, it } from "vitest";
import { capButtons, escapeTelegramMarkdownV2, smsSegmentEstimate, splitForChannel, toWhatsAppFormat } from "./channel-format.js";

// Spec D12.M5.1 (D12.8.6): every outbound channel gets text within its limit, in order.
describe("outbound channel formatting (D12.M5.1)", () => {
  it("splits a 5,000-character Discord answer into ordered pieces of at most 2,000 characters", () => {
    const paragraphs = Array.from({ length: 50 }, (_, i) => `Paragraph ${i} ${"word ".repeat(18).trim()}.`);
    const text = paragraphs.join("\n\n");
    expect(text.length).toBeGreaterThan(5000);
    const parts = splitForChannel(text, "discord");
    expect(parts.length).toBeGreaterThanOrEqual(3);
    for (const part of parts) expect(part.length).toBeLessThanOrEqual(2000);
    expect(parts.join("\n\n").replace(/\s+/g, " ")).toBe(text.replace(/\s+/g, " ").trim());
    expect(parts[0]!.startsWith("Paragraph 0 ")).toBe(true);
    expect(parts[parts.length - 1]!.includes("Paragraph 49 ")).toBe(true);
  });

  it("hard-cuts text with no break points at the channel limit", () => {
    const parts = splitForChannel("x".repeat(4500), "sms");
    expect(parts.every((part) => part.length <= 1600)).toBe(true);
    expect(parts.join("")).toBe("x".repeat(4500));
  });

  it("returns short text unchanged and empty text as no messages", () => {
    expect(splitForChannel("hello", "telegram")).toEqual(["hello"]);
    expect(splitForChannel("", "telegram")).toEqual([]);
  });

  it("escapes Telegram MarkdownV2 reserved characters including _ * [ ] ( ) ~", () => {
    expect(escapeTelegramMarkdownV2("a_b *c* [d](e) ~f~")).toBe("a\\_b \\*c\\* \\[d\\]\\(e\\) \\~f\\~");
  });

  it("converts Markdown bold to WhatsApp single-asterisk bold", () => {
    expect(toWhatsAppFormat("this is **bold** text")).toBe("this is *bold* text");
  });

  it("caps WhatsApp to three buttons with 20-character titles and offers a list fallback", () => {
    const actions = [
      { id: "1", title: "Book a appointment today" },
      { id: "2", title: "Pricing" },
      { id: "3", title: "Talk to a human" },
      { id: "4", title: "Opening hours" },
      { id: "5", title: "Cancel" },
    ];
    const capped = capButtons("whatsapp", actions);
    expect(capped.buttons.map((b) => b.id)).toEqual(["1", "2", "3"]);
    expect(capped.buttons[0]!.title.length).toBeLessThanOrEqual(20);
    expect(capped.listFallback?.length).toBe(5);
  });

  it("does not add a list fallback when every action fits", () => {
    const capped = capButtons("whatsapp", [{ id: "1", title: "Yes" }]);
    expect(capped.listFallback).toBeNull();
  });

  it("estimates SMS segments", () => {
    expect(smsSegmentEstimate("")).toBe(0);
    expect(smsSegmentEstimate("a".repeat(153))).toBe(1);
    expect(smsSegmentEstimate("a".repeat(154))).toBe(2);
  });
});
