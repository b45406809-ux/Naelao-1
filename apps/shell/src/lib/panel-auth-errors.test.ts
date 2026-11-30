import { afterEach, describe, expect, it, vi } from "vitest";
import { listSpaceSharedExtensionUpdateReceipts } from "./api";
import { userFacingErrorMessage } from "./user-facing-errors";

const session = { sessionToken: "tok", endUserId: "u1" } as Parameters<typeof listSpaceSharedExtensionUpdateReceipts>[1];

describe("owner-only panel failures", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([401, 403, 404])("shows an empty update history when receipts answer %i", async (status) => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error_code: "x", message: "Malformed JWT" }, { status })));
    await expect(listSpaceSharedExtensionUpdateReceipts("s1", session)).resolves.toEqual({ receipts: [] });
  });

  it("still surfaces other failures", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error_code: "boom" }, { status: 400 })));
    await expect(listSpaceSharedExtensionUpdateReceipts("s1", session)).rejects.toBeTruthy();
  });

  it("never shows raw JWT parser text", () => {
    const text = userFacingErrorMessage(new Error("Malformed JWT"));
    expect(text).not.toMatch(/jwt/i);
    expect(text).toMatch(/sign in/i);
  });

  it("explains owner/admin-only denials", () => {
    expect(userFacingErrorMessage(new Error("forbidden"), "owner_or_admin_required")).toBe("Only the Space owner or an admin can manage this.");
  });
});
