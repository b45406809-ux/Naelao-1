import { describe, expect, it } from "vitest";
import { browserTextReceipt } from "./browser-use.js";

describe("browser text receipts", () => {
  it("preserves bounded observation pagination metadata", () => {
    const text = "a".repeat(1_199) + "🙂";
    expect(browserTextReceipt({
      result: { text, textPage: 2, hasMoreText: true, textPaginationCapped: false, untrusted: true },
    })).toMatchObject({ accessibility_text: text, textPage: 2, hasMoreText: true, textPaginationCapped: false, untrusted: true });
    expect(Array.from(text)).toHaveLength(1_200);
    expect((browserTextReceipt({ text }) as { accessibility_text: string }).accessibility_text.endsWith("🙂")).toBe(true);
  });
});
