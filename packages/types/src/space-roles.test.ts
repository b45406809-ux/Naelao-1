import { describe, expect, it } from "vitest";
import { SPACE_ROLE_RANK, spaceRoleAtLeast } from "./space-roles.js";

describe("D02.W7 shared Space role rank", () => {
  it("orders viewer < member < admin < owner", () => {
    expect(SPACE_ROLE_RANK).toEqual({ viewer: 0, member: 1, admin: 2, owner: 3 });
    expect(spaceRoleAtLeast("owner", "admin")).toBe(true);
    expect(spaceRoleAtLeast("admin", "admin")).toBe(true);
    expect(spaceRoleAtLeast("member", "admin")).toBe(false);
  });

  it("treats a missing or unknown role as no access", () => {
    expect(spaceRoleAtLeast(null, "viewer")).toBe(false);
    expect(spaceRoleAtLeast(undefined, "viewer")).toBe(false);
    expect(spaceRoleAtLeast("superadmin", "viewer")).toBe(false);
  });
});
