import { describe, expect, it } from "vitest";
import { ApiError } from "./request";
import { isProductPanelAuthUnavailable, PRODUCT_PANEL_UNAVAILABLE_MESSAGE } from "./product-panel-auth";

describe("product panel authentication boundary", () => {
  it("recognizes the product session sent to a platform JWT-only panel API", () => {
    expect(isProductPanelAuthUnavailable(new ApiError("Malformed JWT", 401, "unauthorized"))).toBe(true);
  });

  it("does not hide unrelated authorization or service failures", () => {
    expect(isProductPanelAuthUnavailable(new ApiError("forbidden", 403, "forbidden"))).toBe(false);
    expect(isProductPanelAuthUnavailable(new ApiError("Service unavailable", 503, "unavailable"))).toBe(false);
    expect(PRODUCT_PANEL_UNAVAILABLE_MESSAGE).not.toMatch(/jwt|sign in/i);
  });
});
