import { describe, expect, it } from "vitest";
import { browserTextReceipt } from "./browser-use.js";

describe("browser text receipts", () => {
  it("preserves bounded observation pagination metadata", () => {
    expect(browserTextReceipt({
      result: { text: "page two", textPage: 2, hasMoreText: true, textPaginationCapped: false, untrusted: true },
    })).toMatchObject({ accessibility_text: "page two", textPage: 2, hasMoreText: true, textPaginationCapped: false, untrusted: true });
  });
});
