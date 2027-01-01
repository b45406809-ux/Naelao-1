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
  it("opens the place each kind is about", () => {
    expect(newsPath({ kind: "approval_requested", project_id: null })).toBe("approvals");
    expect(newsPath({ kind: "status_incident", project_id: null })).toBe("/status");
    expect(newsPath({ kind: "usage_alert", project_id: null })).toBe("usage");
    expect(newsPath({ kind: "inbound_message_blocked", project_id: "p" })).toBe("inbox");
    expect(newsPath({ kind: "channel_extension_session_save_failed", project_id: "p" })).toBe("inbox");
    expect(newsPath({ kind: "extension_publisher_revoked", project_id: null })).toBe("discover");
    expect(newsPath({ kind: "run_failed", project_id: "p" }, "b")).toBe("bots/p");
    expect(newsPath({ kind: "rfc_discussion_card", project_id: "b" }, "b")).toBe("tickets");
    expect(newsPath({ kind: "user_daily_digest", project_id: null })).toBeNull();
  });
});
