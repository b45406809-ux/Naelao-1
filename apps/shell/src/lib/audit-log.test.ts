import { describe, expect, it } from "vitest";
import { auditSentence, type AuditEvent } from "./api/audit";

const event = (event_type: string, detail: AuditEvent["detail"] = {}): AuditEvent =>
  ({ id: "1", category: "membership", event_type, actor_id: null, at: "2026-12-16T10:00:00.000Z", detail });
const name = (id: string) => ({ u1: "Ana" })[id] ?? "A member";

describe("11.G12 activity log wording", () => {
  it("says what happened in plain words", () => {
    expect(auditSentence(event("space_member_role_changed", { end_user_id: "u1", from: "member", to: "admin" }), name)).toBe("Ana's role changed from member to admin");
    expect(auditSentence(event("job_run_failed", { job: "Daily digest" }), name)).toBe("Scheduled run failed: Daily digest");
    expect(auditSentence(event("bot_app_permission_changed", { app: "notion", to: "read" }), name)).toBe("What a bot may do with notion changed to read");
    expect(auditSentence(event("approval_requested"), name)).toBe("A bot asked for approval");
  });

  it("falls back to the event type for events it does not know", () => {
    expect(auditSentence(event("space_something_new"), name)).toBe("Something new");
  });
});
