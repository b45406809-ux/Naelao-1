import { describe, expect, it } from "vitest";
import { PRODUCT_END_USER_PATH_PATTERNS } from "./index.js";

// The Connected apps page's "custom OAuth app" form answered "Malformed JWT" to product owners until these were listed.
describe("custom OAuth routes for product users", () => {
  it("reaches both routes and nothing under them", () => {
    const reached = (path: string) => PRODUCT_END_USER_PATH_PATTERNS.some((pattern) => pattern.test(path));
    expect(reached("/spaces/s/connectors/custom-oauth-start")).toBe(true);
    expect(reached("/spaces/s/connectors/custom-oauth-redirect")).toBe(true);
    expect(reached("/spaces/s/connectors/custom-oauth-start/other")).toBe(false);
  });
});
