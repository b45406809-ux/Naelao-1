import { describe, expect, it } from "vitest";
import { PRODUCT_END_USER_PATH_PATTERNS } from "./index.js";

describe("P24.07 shared Project reply routing", () => {
  it("accepts a member's sign-in for the reply, and not for the internal run check", () => {
    const allowed = (path: string) => PRODUCT_END_USER_PATH_PATTERNS.some((pattern) => pattern.test(path));
    expect(allowed("/spaces/s1/shared-projects/p1/reply")).toBe(true);
    expect(allowed("/spaces/s1/shared-projects/p1/reply/stop")).toBe(true);
    expect(allowed("/spaces/s1/shared-projects/p1/apps/gmail/connect")).toBe(true);
    expect(allowed("/spaces/s1/shared-projects/p1/app-save")).toBe(false);
    expect(allowed("/spaces/s1/shared-projects/p1/run-authority")).toBe(false);
    expect(allowed("/spaces/s1/shared-projects/p1/funding")).toBe(true);
    expect(allowed("/spaces/s1/shared-projects/p1/files/outbox/a.md")).toBe(true);
    expect(allowed("/spaces/s1/shared-projects/p1/files-access")).toBe(false);
  });
});
