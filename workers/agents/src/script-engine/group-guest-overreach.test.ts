import { describe, expect, it } from "vitest";
import { groupGuestOverreach } from "./loop.js";

// D04.M3.3 (2): a write outside the accepted target becomes a question for the bot's owner.
describe("group guest overreach", () => {
  const env = { groupGuestFileAccess: "edit_named_target", groupGuestTargetPath: "website" };
  it("asks for a write outside the target, and only for that", () => {
    expect(groupGuestOverreach(env, "Write", { path: "./notes.md" })).toMatchObject({ path: "notes.md" });
    expect(groupGuestOverreach(env, "Edit", { path: "website-old/a.html" })?.reason).toContain("website");
    for (const inside of ["website", "website/a.html", "/website/b.css"]) expect(groupGuestOverreach(env, "Write", { path: inside })).toBeUndefined();
    expect(groupGuestOverreach(env, "Write", { path: "website/../secret" })).toBeUndefined();
    expect(groupGuestOverreach(env, "Read", { path: "notes.md" })).toBeUndefined();
    expect(groupGuestOverreach({ groupGuestFileAccess: "read_only" }, "Write", { path: "notes.md" })).toBeUndefined();
  });
});
