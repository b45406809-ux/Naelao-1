import { describe, expect, it } from "vitest";
import { decideSpaceLeave } from "./member-leave.js";

describe("decideSpaceLeave", () => {
  const bot = { id: "p1", name: "Support bot" };
  it("lets a non-last member leave", () => {
    expect(decideSpaceLeave({ actorRole: "member", activeOwnerCount: 1, ownedBots: [] })).toEqual({ ok: true });
    expect(decideSpaceLeave({ actorRole: "owner", activeOwnerCount: 2, ownedBots: [] })).toEqual({ ok: true });
  });
  it("refuses the last active owner", () => {
    expect(decideSpaceLeave({ actorRole: "owner", activeOwnerCount: 1, ownedBots: [] }))
      .toEqual({ ok: false, status: 409, error_code: "last_owner_required" });
  });
  it("lists owned bots that block the leave", () => {
    expect(decideSpaceLeave({ actorRole: "member", activeOwnerCount: 1, ownedBots: [bot] }))
      .toEqual({ ok: false, status: 409, error_code: "owned_bots_block_leave", bots: [bot] });
  });
  it("refuses a non-member", () => {
    expect(decideSpaceLeave({ actorRole: null, activeOwnerCount: 1, ownedBots: [] }))
      .toEqual({ ok: false, status: 404, error_code: "member_not_found" });
  });
});
