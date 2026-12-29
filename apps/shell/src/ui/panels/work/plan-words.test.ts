import { describe, expect, it } from "vitest";
import { overLines, quoteWords } from "./plan-words";

const quote = { kind: "upgrade" as const, dueNowUsd: 80, creditsNow: 9000, nextRenewalUsd: 149, effectiveAt: "2026-12-28T00:00:00Z" };
describe("plan words", () => {
  it("says the price before anyone pays", () => {
    const words = quoteWords(quote, "Scale");
    expect(words.title).toBe("Pay $80 today for Scale");
    expect(words.text).toContain("$149 a month");
    expect(words.yes).toBe("Pay $80");
  });
  it("does not ask for money that is not due", () => expect(quoteWords({ ...quote, dueNowUsd: 0 }, "Scale").yes).toBe("Move to Scale"));
  it("says when a smaller plan starts", () => expect(quoteWords({ ...quote, kind: "downgrade" }, "Free").text).toContain("Dec 28, 2026"));
  it("says what is above a smaller plan", () => expect(overLines([{ key: "seats", requested: 4, allowed: 1 }, { key: "voice", requested: true, allowed: false }])).toEqual(["You use 4 people, it has 1", "It has no voice calls"]));
});
