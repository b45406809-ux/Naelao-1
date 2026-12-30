import { describe, expect, it } from "vitest";
import type { SharedMember } from "@/lib/api/shared-projects";
import { accessName, codeText, isNoteKey, noteKey, sortMembers, staysReason, waitsForOwner } from "./words";

const member = (id: string, role: SharedMember["role"], more: Partial<SharedMember> = {}): SharedMember => ({
  id, role, principal_type: role === "lead" || role === "participant" ? "bot" : "human", principal_id: id, status: "active", revision: 1, requested_preset: null, accepted_preset: null, ...more,
});

describe("project words", () => {
  it("names every access level, and none", () => {
    expect(accessName("full")).toBe("Full access");
    expect(accessName("edit_named_target")).toBe("One file");
    expect(accessName(null)).toBe("No access yet");
  });
  it("waits for a bot's owner when more is asked than agreed", () => {
    expect(waitsForOwner(member("a", "participant", { requested_preset: "full", accepted_preset: "read_only" }))).toBe(true);
    expect(waitsForOwner(member("a", "participant", { requested_preset: "full", accepted_preset: "full" }))).toBe(false);
    expect(waitsForOwner(member("a", "member", { status: "pending" }))).toBe(true);
    expect(waitsForOwner(member("a", "member"))).toBe(false);
  });
  it("lists the owner first and invited ones after active ones", () => {
    const list = [member("bot", "participant"), member("lead", "lead"), member("new", "member", { status: "pending" }), member("sam", "member"), member("jo", "owner")];
    expect(sortMembers(list).map((item) => item.id)).toEqual(["jo", "sam", "new", "lead", "bot"]);
  });
  it("never shows a code", () => {
    expect(staysReason("something_new")).toBe("it needs a check first");
    expect(codeText({ errorCode: "stale_revision" })).toMatch(/changed this/);
    expect(codeText(new Error("x"))).toBeUndefined();
  });
  it("makes a key bots can compare from any title", () => {
    expect(noteKey("Our official website")).toBe("our_official_website");
    for (const label of ["24/7 line: who answers?", "Café Zoë", "¿?", "x".repeat(300)]) expect(isNoteKey(noteKey(label))).toBe(true);
  });
});
