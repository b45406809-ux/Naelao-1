import { describe, expect, it } from "vitest";
import { canAssignChannelInboxTo } from "./channel-inbox-assignee.js";

describe("channel inbox assignee eligibility", () => {
  it.each(["owner", "admin", "member"])("accepts active operational Space roles (%s)", role => {
    expect(canAssignChannelInboxTo(role)).toBe(true);
  });

  it.each(["viewer", null, undefined, "removed", "owner-like"])("rejects non-operational or missing roles (%s)", role => {
    expect(canAssignChannelInboxTo(role)).toBe(false);
  });
});
