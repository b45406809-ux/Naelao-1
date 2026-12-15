import { describe, expect, it } from "vitest";
import { assignableRoles, chatRetentionLabel, memberRoleErrorText } from "./member-roles";

describe("assignableRoles", () => {
  const base = { actorId: "me", targetId: "you", activeOwnerCount: 2 };
  it("offers owner only to owners", () => {
    expect(assignableRoles({ ...base, actorRole: "owner", targetRole: "member" })).toEqual(["member", "admin", "owner"]);
    expect(assignableRoles({ ...base, actorRole: "admin", targetRole: "member" })).toEqual(["member", "admin"]);
    expect(assignableRoles({ ...base, actorRole: "admin", targetRole: "owner" })).toEqual([]);
  });
  it("gives members no control", () => {
    expect(assignableRoles({ ...base, actorRole: "member", targetRole: "member" })).toEqual([]);
    expect(assignableRoles({ ...base, actorRole: undefined, targetRole: "member" })).toEqual([]);
  });
  it("never offers self-promotion or demoting the last owner", () => {
    expect(assignableRoles({ actorId: "me", targetId: "me", actorRole: "admin", targetRole: "admin", activeOwnerCount: 1 })).toEqual(["member", "admin"]);
    expect(assignableRoles({ actorId: "me", targetId: "me", actorRole: "owner", targetRole: "owner", activeOwnerCount: 1 })).toEqual([]);
    expect(assignableRoles({ actorId: "me", targetId: "me", actorRole: "owner", targetRole: "owner", activeOwnerCount: 2 })).toEqual(["member", "admin", "owner"]);
  });
});

describe("labels", () => {
  it("maps server error codes and retention windows to plain text", () => {
    expect(memberRoleErrorText("last_owner_required")).toMatch(/at least one owner/);
    expect(memberRoleErrorText(undefined)).toMatch(/Couldn't change/);
    expect(chatRetentionLabel(null)).toBe("Forever");
    expect(chatRetentionLabel(90)).toBe("90 days");
  });
});
