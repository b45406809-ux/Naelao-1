import { describe, expect, it } from "vitest";
import { tokenChargeMicrosAtPrice } from "./rate-card.js";

describe("tokenChargeMicrosAtPrice (spec T0-1)", () => {
  it("returns zero for zero usage", () => {
    expect(tokenChargeMicrosAtPrice(0, 0, 0.000001, 0.000002)).toBe(0);
  });

  it("applies the margin once and rounds up with no minimum floor", () => {
    // 1000 input tokens at $0.000001 and 500 output at $0.000002 = $0.002 provider cost.
    // ceil(0.002 × 1e6 × 1.15) = 2300 micro-USD.
    expect(tokenChargeMicrosAtPrice(1000, 500, 0.000001, 0.000002)).toBe(2300);
  });

  it("keeps tiny calls below one cent instead of flooring them to a credit", () => {
    // 10 input tokens at $0.000001 = $0.00001; ceil(0.00001 × 1e6 × 1.15) = 12 micro-USD.
    expect(tokenChargeMicrosAtPrice(10, 0, 0.000001, 0)).toBe(12);
  });

  it("rejects non-integer counts and out-of-range prices", () => {
    expect(() => tokenChargeMicrosAtPrice(1.5, 0, 0.000001, 0)).toThrow(RangeError);
    expect(() => tokenChargeMicrosAtPrice(1, 0, -0.1, 0)).toThrow(RangeError);
    expect(() => tokenChargeMicrosAtPrice(1, 0, 2, 0)).toThrow(RangeError);
    expect(() => tokenChargeMicrosAtPrice(1, 0, 0.000001, 0, 0.5)).toThrow(RangeError);
  });
});
