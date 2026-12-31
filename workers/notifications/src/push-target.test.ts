import { describe, expect, it } from "vitest";
import { pushTargetPath } from "./push-target.js";

describe("where a push opens (D22.W12)", () => {
  it("opens approvals for a decision and the chat for a mention", () => {
    expect(pushTargetPath("decision", "approval:a1:u1:web_push")).toBe("/approvals");
    expect(pushTargetPath(undefined, "approval:a1:u1:web_push")).toBe("/approvals");
    expect(pushTargetPath("mention", "mention:thread-1:msg-1:u1")).toBe("/threads/thread-1");
  });
  it("falls back to Activity for anything else or a malformed id", () => {
    expect(pushTargetPath("credits", "managed-cost-alert:x")).toBe("/notifications");
    expect(pushTargetPath("mention", "mention:../x:m:u")).toBe("/notifications");
    expect(pushTargetPath("mention", null)).toBe("/notifications");
  });
});
