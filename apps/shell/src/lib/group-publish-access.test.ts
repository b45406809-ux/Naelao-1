import { describe, expect, it } from "vitest";
import { canShowGroupFilePublisher } from "./group-publish-access";

const ownerGroup = { group: true, threadId: "thread-a", groupHostBotId: "bot-a", projectId: "bot-a", projectOwnerId: "user-a", viewerId: "user-a" };

describe("group file publisher visibility", () => {
  it("shows the action only to the owner of the host bot in its group chat", () => {
    expect(canShowGroupFilePublisher(ownerGroup)).toBe(true);
    expect(canShowGroupFilePublisher({ ...ownerGroup, viewerId: "user-b" })).toBe(false);
    expect(canShowGroupFilePublisher({ ...ownerGroup, projectId: "bot-b" })).toBe(false);
    expect(canShowGroupFilePublisher({ ...ownerGroup, group: false })).toBe(false);
    expect(canShowGroupFilePublisher({ ...ownerGroup, threadId: undefined })).toBe(false);
  });
});
