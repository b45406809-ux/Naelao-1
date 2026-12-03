import { describe, expect, it } from "vitest";
import { resolveGroupGuestFileAccess } from "./group-guest-access.js";

describe("group guest shared-file capability", () => {
  it("grants add-only access only when the requested and owner-accepted presets match", () => {
    expect(resolveGroupGuestFileAccess("shared_files", "shared_files", "editor")).toBe("shared_files_add_only");
    for (const preset of ["read_only", "edit_named_target", "full"] as const) {
      expect(resolveGroupGuestFileAccess(preset, "shared_files", "owner")).toBe("read_only");
      expect(resolveGroupGuestFileAccess("shared_files", preset, "editor")).toBe("read_only");
      expect(resolveGroupGuestFileAccess(preset, preset, "owner")).toBe("read_only");
    }
    expect(resolveGroupGuestFileAccess("shared_files", "shared_files", "viewer")).toBe("read_only");
    expect(resolveGroupGuestFileAccess("shared_files", "shared_files", undefined)).toBe("read_only");
  });
});
