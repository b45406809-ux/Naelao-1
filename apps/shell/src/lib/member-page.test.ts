// D02.M4.2: the Members list pages through large Spaces and filters by name or email.
import { describe, expect, it } from "vitest";
import { MEMBER_PAGE_SIZE, pageOfMembers } from "./member-page";

const members = Array.from({ length: 1000 }, (_, index) => ({
  end_user_id: `u${index}`,
  display_name: index % 100 === 0 ? `Admin ${index}` : `Person ${index}`,
  email: `person${index}@example.invalid`,
}));

describe("pageOfMembers (D02.M4.2)", () => {
  it("returns the first page of 50 out of 1,000 members", () => {
    const page = pageOfMembers(members, { query: "", page: 0 });
    expect(MEMBER_PAGE_SIZE).toBe(50);
    expect(page.items).toHaveLength(50);
    expect(page.items[0]!.end_user_id).toBe("u0");
    expect(page.total).toBe(1000);
    expect(page.pageCount).toBe(20);
  });

  it("moves to the last page, which may be partial, and clamps out-of-range pages", () => {
    expect(pageOfMembers(members, { query: "", page: 19 }).items).toHaveLength(50);
    const beyond = pageOfMembers(members, { query: "", page: 500 });
    expect(beyond.page).toBe(19);
    expect(beyond.items[0]!.end_user_id).toBe("u950");
    expect(pageOfMembers(members, { query: "", page: -3 }).page).toBe(0);
  });

  it("filters by display name or email, case-insensitively, before paging", () => {
    const found = pageOfMembers(members, { query: "ADMIN 9", page: 0 });
    expect(found.total).toBe(1);
    expect(found.items.map((m) => m.display_name)).toEqual(["Admin 900"]);
    expect(pageOfMembers(members, { query: "person 4", page: 0 }).total).toBe(110);
    const byEmail = pageOfMembers(members, { query: "person42@", page: 0 });
    expect(byEmail.items.map((m) => m.end_user_id)).toEqual(["u42"]);
  });

  it("an empty result has one empty page", () => {
    const none = pageOfMembers(members, { query: "no such person", page: 3 });
    expect(none).toMatchObject({ items: [], total: 0, page: 0, pageCount: 1 });
  });
});
