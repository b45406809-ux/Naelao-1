// D02.W3: which member actions the Members page offers. Mirrors decideMemberRemoval in
// workers/spaces/src/member-role-change.ts; the server remains the authority.
import { describe, expect, it } from "vitest";
import { memberActionsFor } from "./member-actions";

const base = { actorId: "actor", targetId: "target", activeOwnerCount: 2, targetSuspended: false };

describe("memberActionsFor (D02.W3)", () => {
  it("gives an ordinary member no actions on anyone", () => {
    expect(memberActionsFor({ ...base, actorRole: "member", targetRole: "member" })).toEqual({ canRemove: false, canSuspend: false });
    expect(memberActionsFor({ ...base, actorRole: "member", targetRole: "admin" })).toEqual({ canRemove: false, canSuspend: false });
  });

  it("lets an admin remove and suspend a member", () => {
    expect(memberActionsFor({ ...base, actorRole: "admin", targetRole: "member" })).toEqual({ canRemove: true, canSuspend: true });
  });

  it("does not let an admin act on an owner", () => {
    expect(memberActionsFor({ ...base, actorRole: "admin", targetRole: "owner" })).toEqual({ canRemove: false, canSuspend: false });
  });

  it("lets an owner act on another owner while another active owner remains", () => {
    expect(memberActionsFor({ ...base, actorRole: "owner", targetRole: "owner" })).toEqual({ canRemove: true, canSuspend: true });
  });

  it("never offers the last active owner for removal or suspension", () => {
    expect(memberActionsFor({ ...base, actorRole: "owner", targetRole: "owner", activeOwnerCount: 1 })).toEqual({ canRemove: false, canSuspend: false });
  });

  it("never offers an actor action on themselves; leaving belongs to the leave flow", () => {
    expect(memberActionsFor({ ...base, actorRole: "owner", targetId: "actor", targetRole: "member" })).toEqual({ canRemove: false, canSuspend: false });
  });

  it("offers no suspend for a member already suspended, but still offers removal", () => {
    expect(memberActionsFor({ ...base, actorRole: "admin", targetRole: "member", targetSuspended: true })).toEqual({ canRemove: true, canSuspend: false });
  });

  it("gives no actions when the actor has no role", () => {
    expect(memberActionsFor({ ...base, actorRole: null, targetRole: "member" })).toEqual({ canRemove: false, canSuspend: false });
  });
});
