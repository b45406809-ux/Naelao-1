import { describe, expect, it } from "vitest";
import { PRODUCT_END_USER_PATH_PATTERNS } from "./index";

const allowed = (path: string) => PRODUCT_END_USER_PATH_PATTERNS.some((pattern) => pattern.test(path));

describe("Product-session paths for member roles and chat retention", () => {
  it("admits the membership list, one member's role and the retention setting", () => {
    expect(allowed("/spaces/s1/memberships")).toBe(true);
    expect(allowed("/spaces/s1/memberships/eu_123")).toBe(true);
    expect(allowed("/spaces/s1/chat-retention")).toBe(true);
  });
  it("does not widen to nested membership or retention paths", () => {
    expect(allowed("/spaces/s1/memberships/eu_123/extra")).toBe(false);
    expect(allowed("/spaces/s1/chat-retention/run")).toBe(false);
  });
});
