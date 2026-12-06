import { describe, expect, it } from "vitest";
import { PRODUCT_END_USER_PATH_PATTERNS } from "./index.js";

describe("bot app grants product-session route", () => {
  it("resolves the product end user for the Connected apps permission grid only", () => {
    expect(PRODUCT_END_USER_PATH_PATTERNS.some((p) => p.test("/spaces/s/connectors/app-grants"))).toBe(true);
    expect(PRODUCT_END_USER_PATH_PATTERNS.some((p) => p.test("/spaces/s/connectors/app-grants/other"))).toBe(false);
  });
});
