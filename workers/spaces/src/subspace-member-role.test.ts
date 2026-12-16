import { describe, expect, it } from "vitest";
import { canAssignSubspaceMemberRole } from "./subspace-member-role.js";

describe("D02.W4 sub-space member role assignment (A-D02-M2.9-1)", () => {
  it("rejects assigning owner from a sub-space manager who is not the root owner", () => {
    expect(canAssignSubspaceMemberRole("owner", "admin")).toBe(false);
    expect(canAssignSubspaceMemberRole("owner", "member")).toBe(false);
    expect(canAssignSubspaceMemberRole("owner", "")).toBe(false);
  });

  it("allows assigning owner only when the caller is the root Space owner", () => {
    expect(canAssignSubspaceMemberRole("owner", "owner")).toBe(true);
  });

  it("keeps the other sub-space roles open to a manager", () => {
    for (const role of ["admin", "editor", "member", "viewer"]) {
      expect(canAssignSubspaceMemberRole(role, "admin")).toBe(true);
    }
  });
});
