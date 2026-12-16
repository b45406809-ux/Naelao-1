import { describe, expect, it } from "vitest";
import { stripQuotedText } from "./quote-strip.js";

describe("stripQuotedText (D12b.M1.7)", () => {
  const cases: Array<[string, string, string]> = [
    ["gmail reply", "Thanks, see you Tuesday.\n\nOn Mon, Jan 5, 2026 at 9:14 AM Ana <ana@customer.example> wrote:\n> Can we meet?\n> Thanks", "Thanks, see you Tuesday."],
    ["outlook original message", "Yes that works.\n\n-----Original Message-----\nFrom: Ana\nSent: Monday\nTo: Bot\nSubject: meet\n\nCan we meet?", "Yes that works."],
    ["outlook header block", "Confirmed.\n\nFrom: Ana <ana@customer.example>\nSent: Monday, January 5, 2026 9:14 AM\nTo: bot@x.example\nSubject: RE: meet\n\nold text", "Confirmed."],
    ["plain quoted lines only", "Ok\n> earlier\n> more", "Ok"],
    ["signature delimiter", "Send the invoice please.\n-- \nAna Ruiz\nCEO, Customer Ltd", "Send the invoice please."],
    ["mobile footer", "Booked it.\n\nSent from my iPhone", "Booked it."],
    ["no quoting", "Just a plain new message.", "Just a plain new message."],
    ["german quoting", "Passt.\n\nAm Mo., 5. Jan. 2026 um 09:14 schrieb Ana:\n> Treffen?", "Passt."],
  ];
  for (const [name, input, expected] of cases) {
    it(`keeps only new content for ${name}`, () => {
      expect(stripQuotedText(input)).toBe(expected);
    });
  }

  it("never removes text that is not quoted and keeps multi-paragraph replies", () => {
    const input = "First paragraph.\n\nSecond paragraph with a > sign in prose: 3 > 2.\n\nOn Tue someone wrote:\n> old";
    expect(stripQuotedText(input)).toBe("First paragraph.\n\nSecond paragraph with a > sign in prose: 3 > 2.");
  });

  it("returns an empty string when the whole body is quoted history", () => {
    expect(stripQuotedText("> only quoted\n> lines")).toBe("");
  });

  it("preserves RTL and non-Latin text", () => {
    expect(stripQuotedText("مرحبا، نعم.\n\nOn Mon Ana wrote:\n> سؤال")).toBe("مرحبا، نعم.");
  });
});
