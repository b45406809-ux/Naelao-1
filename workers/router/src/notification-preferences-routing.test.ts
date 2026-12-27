import { describe, expect, it } from "vitest";
import { PRODUCT_END_USER_PATH_PATTERNS } from "./index.js";

describe("notification preferences product-session route", () => {
  it("resolves the product end user for the caller's own preferences", () => {
    expect(PRODUCT_END_USER_PATH_PATTERNS.some((p) => p.test("/spaces/s/notification-preferences"))).toBe(true);
    expect(PRODUCT_END_USER_PATH_PATTERNS.some((p) => p.test("/spaces/s/notification-preferences/other"))).toBe(false);
  });

  it("resolves the product end user for the per-kind channel routes", () => {
    for (const path of ["/spaces/s/notification-kinds", "/spaces/s/notification-defaults"]) expect(PRODUCT_END_USER_PATH_PATTERNS.some((p) => p.test(path))).toBe(true);
    expect(PRODUCT_END_USER_PATH_PATTERNS.some((p) => p.test("/spaces/s/notification-kinds/other"))).toBe(false);
  });
});
