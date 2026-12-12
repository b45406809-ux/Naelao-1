import { describe, expect, it } from "vitest";
import { computeTokenCostMicro } from "./index.js";
import { tokenChargeMicros, tokensToCredits } from "./credits.js";
import { DEFAULT_MARGIN } from "./rate-card.js";

describe("tokenChargeMicros (fixed-rate spec charge)", () => {
  const model = "claude-sonnet-5-5";
  it("is zero for zero usage and for BYOK", () => {
    expect(tokenChargeMicros(0, 0, model)).toBe(0);
    expect(tokenChargeMicros(1000, 500, model, true)).toBe(0);
  });
  it("equals ceil(provider micro-USD x margin) and is not floored to a credit", () => {
    const provider = computeTokenCostMicro(1000, 500, model);
    expect(tokenChargeMicros(1000, 500, model)).toBe(Math.ceil(provider * DEFAULT_MARGIN));
    // The credit path rounds up to a whole credit (10,000 micro-USD) and so overstates small calls.
    expect(tokenChargeMicros(1000, 500, model)).toBeLessThanOrEqual(tokensToCredits(1000, 500, model) * 10_000);
  });
  it("rejects non-finite or negative counts", () => {
    expect(() => tokenChargeMicros(-1, 0, model)).toThrow(RangeError);
  });
});
