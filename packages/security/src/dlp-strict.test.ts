import { describe, expect, it } from "vitest";
import { EgressDlpBlockError, scanAndScrubEgress } from "./dlp.js";

// D14.M3.4: rules for requests a model wrote. Positives block; order numbers and UUIDs do not.
const block = (text: string) => () => scanAndScrubEgress(text, "block", { strict: true });
const jwt = `eyJ${"a".repeat(20)}.eyJ${"b".repeat(20)}.${"c".repeat(30)}`;

describe("strict DLP rules", () => {
  it("blocks AWS keys, JWTs and valid IBANs", () => {
    for (const text of ["id=AKIAIOSFODNN7EXAMPLE", `token=${jwt}`, "pay DE89 3704 0044 0532 0130 00 today", "GB82WEST12345698765432"])
      expect(block(text), text).toThrow(EgressDlpBlockError);
  });
  it("leaves order numbers, UUIDs and a mistyped IBAN alone", () => {
    for (const text of ["order NL12 3456 7890 1234 5678", "550e8400-e29b-41d4-a716-446655440000", "DE89 3704 0044 0532 0130 01", "ORD-2026-000123"])
      expect(block(text), text).not.toThrow();
  });
  it("does not apply them to business payloads scanned the ordinary way", () => {
    expect(() => scanAndScrubEgress("IBAN DE89 3704 0044 0532 0130 00", "block")).not.toThrow();
  });
});
