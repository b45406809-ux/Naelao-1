import { describe, expect, it } from "vitest";
import { approvalSubjectForAction } from "./loop.js";
import { plainAction } from "./plain-action.js";

describe("what an approval is about", () => {
  it("judges a hand-off to a cabinet worker as the operation it does", () => {
    const params = { worker_id: "comms_worker", task: { operation: "notify.email", params: { to: "a@example.com" } } };
    const expected = { name: "notify.email", params: { to: "a@example.com" } };
    expect(approvalSubjectForAction("delegate_to_space_worker", params)).toEqual(expected);
    expect(approvalSubjectForAction("Bash", { commands: `naelao worker comms_worker notify.email --params '{"to":"a@example.com"}'` })).toEqual(expected);
    expect(approvalSubjectForAction("delegate_to_space_worker", { task: "not json" }).name).toBe("delegate_to_space_worker");
  });

  it("is said without tool names", () => {
    expect(plainAction("notify.email")).toBe("send an email");
    expect(plainAction("project_journal.tell_session")).toBe("send a note to your other chats");
    expect(plainAction("mail.send_message")).not.toMatch(/[._]/);
  });
});
