import { describe, expect, it } from "vitest";
import { PRODUCT_END_USER_PATH_PATTERNS } from "./index";

// H3: product end users (shell, nps_ session) may read the skills directory of a Space they belong
// to. Membership is checked by the Spaces worker. The Space-less /skills/directory path stays
// JWT-only: it has no Space to check membership against.
describe("skills directory product-session routing (H3)", () => {
  it("allows the Space-scoped skills directory for product end users", () => {
    expect(PRODUCT_END_USER_PATH_PATTERNS.some((re) => re.test("/spaces/space-1/skills/directory"))).toBe(true);
  });

  it("keeps the Space-less skills directory JWT-only", () => {
    expect(PRODUCT_END_USER_PATH_PATTERNS.some((re) => re.test("/skills/directory"))).toBe(false);
    expect(PRODUCT_END_USER_PATH_PATTERNS.some((re) => re.test("/spaces/space-1/skills/directory/extra"))).toBe(false);
  });
});
