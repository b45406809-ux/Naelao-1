import { describe, expect, it } from "vitest";
import { memberScopedSpaceId } from "./space-scope";

// H4: a new account is not a member of the product root Space. Discover used the root by default
// and got 403 "Not a member of this Space" for projects, templates, extensions and archetypes.
describe("member-scoped Space id (H4)", () => {
  const ROOT = "5e6dd7ed-966d-40a6-8021-1cb90bd9c21e";
  const OWN = "b3898739-ee76-48e2-acac-290bff2e733d";

  it("returns nothing until the member list has loaded", () => {
    expect(memberScopedSpaceId(ROOT, null)).toBeNull();
  });

  it("returns nothing for the product root when the user is not a member of it", () => {
    expect(memberScopedSpaceId(ROOT, [OWN])).toBeNull();
    expect(memberScopedSpaceId(ROOT, [])).toBeNull();
  });

  it("returns the active Space when the user is a member of it", () => {
    expect(memberScopedSpaceId(OWN, [OWN])).toBe(OWN);
    expect(memberScopedSpaceId(ROOT, [ROOT, OWN])).toBe(ROOT);
  });

  it("never returns a Space the user is not a member of", () => {
    expect(memberScopedSpaceId(OWN, [ROOT])).toBeNull();
  });
});
