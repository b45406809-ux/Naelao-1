import { describe, expect, it } from "vitest";
import { isValidGroupTargetPath, resolveGroupGuestFileAccess } from "./group-guest-access.js";

describe("group guest preset intersection", () => {
  it("uses the accepted lower ceiling when it is within the requested preset", () => {
    expect(resolveGroupGuestFileAccess("shared_files", "shared_files", "editor")).toEqual({ access: "shared_files_add_only" });
    expect(resolveGroupGuestFileAccess("full", "shared_files", "owner")).toEqual({ access: "shared_files_add_only" });
    expect(resolveGroupGuestFileAccess("full", "edit_named_target", "owner", null, "website/homepage"))
      .toEqual({ access: "edit_named_target", targetPath: "website/homepage" });
    expect(resolveGroupGuestFileAccess("edit_named_target", "edit_named_target", "editor", "website/homepage", "website/homepage"))
      .toEqual({ access: "edit_named_target", targetPath: "website/homepage" });
    expect(resolveGroupGuestFileAccess("full", "full", "owner")).toEqual({ access: "full" });
  });

  it("fails closed for broader, mismatched-target, invalid-target, or ungranted access", () => {
    expect(resolveGroupGuestFileAccess("shared_files", "full", "owner")).toEqual({ access: "read_only" });
    expect(resolveGroupGuestFileAccess("edit_named_target", "edit_named_target", "owner", "website/homepage", "website/other"))
      .toEqual({ access: "read_only" });
    expect(resolveGroupGuestFileAccess("full", "edit_named_target", "owner", null, "../private"))
      .toEqual({ access: "read_only" });
    expect(resolveGroupGuestFileAccess("full", "full", "viewer")).toEqual({ access: "read_only" });
    expect(resolveGroupGuestFileAccess("full", "full", undefined)).toEqual({ access: "read_only" });
  });

  it("accepts only normalized, bounded group-relative target paths", () => {
    expect(isValidGroupTargetPath("website/homepage")).toBe(true);
    for (const value of ["../private", "/etc/passwd", "website\\..\\secret", "website//page", ".avos/tmp", "node_modules/pkg", " "]) {
      expect(isValidGroupTargetPath(value)).toBe(false);
    }
  });
});
