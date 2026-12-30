import { describe, expect, it } from "vitest";
import { newsOf, newsPath } from "./activity";

describe("activity", () => {
  it("sorts news by what it asks of a person", () => {
    expect(newsOf({ kind: "approval_requested", severity: "critical" })).toBe("needs");
    expect(newsOf({ kind: "run_failed", severity: "info" })).toBe("problem");
    expect(newsOf({ kind: "credits", severity: "warning" })).toBe("needs");
    expect(newsOf({ kind: "routine_completed", severity: "info" })).toBe("done");
    expect(newsOf({ kind: "daily_digest", severity: "info" })).toBe("info");
  });
  it("opens the closest place", () => {
    expect(newsPath({ kind: "approval_requested", related_id: "x", project_id: null })).toBe("approvals");
    expect(newsPath({ kind: "a", related_id: "s1", project_id: "b" })).toBe("sessions/s1");
    expect(newsPath({ kind: "a", related_id: null, project_id: "b" }, "b")).toBe("tickets");
    expect(newsPath({ kind: "a", related_id: null, project_id: null })).toBeNull();
  });
});
