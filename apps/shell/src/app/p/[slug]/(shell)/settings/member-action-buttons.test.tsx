// D02.W3: the Members page shows only the member actions the rules allow, rendered as buttons with
// the member's name. Server-rendered markup is enough to check which buttons exist for each role.
import { describe, expect, it } from "vitest";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemberActionButtons } from "./member-action-buttons";
import type { SpaceMember } from "@/lib/api";

const session = { sessionToken: "tok", endUserId: "actor" };

function render(actorRole: string, target: Partial<SpaceMember> = {}, activeOwnerCount = 1) {
  const member = { end_user_id: "bob", role: "member", status: "active", joined_at: "2026-12-01T00:00:00Z", display_name: "Bob", email: null, ...target } as SpaceMember;
  return renderToStaticMarkup(React.createElement(MemberActionButtons, {
    member, name: "Bob", spaceId: "s1", session, actorRole, actorId: "actor", activeOwnerCount,
    onRemoved: () => undefined, onSuspended: () => undefined,
  }));
}

describe("MemberActionButtons (D02.W3)", () => {
  it("an admin sees Suspend and Remove for a plain member, labelled with the member's name", () => {
    const html = render("admin");
    expect(html).toContain('aria-label="Suspend Bob"');
    expect(html).toContain('aria-label="Remove Bob"');
  });

  it("an owner sees the actions for another owner when another owner remains", () => {
    const html = render("owner", { role: "owner" }, 2);
    expect(html).toContain('aria-label="Remove Bob"');
  });

  it("an admin sees no actions for an owner", () => {
    expect(render("admin", { role: "owner" }, 2)).toBe("");
  });

  it("no actions for the last owner, even for an owner", () => {
    expect(render("owner", { role: "owner" }, 1)).toBe("");
  });

  it("a plain member sees no actions", () => {
    expect(render("member")).toBe("");
  });

  it("a suspended member can be removed but not suspended again", () => {
    const html = render("owner", { status: "suspended" });
    expect(html).not.toContain('aria-label="Suspend Bob"');
    expect(html).toContain('aria-label="Remove Bob"');
  });
});
