import { describe, expect, it } from "vitest";
import { assistantInboxMessages, sortUnifiedInboxMessages } from "@/lib/unified-inbox";

describe("assistant inbox search", () => {
  it("namespaces identical message IDs by selected mailbox", () => {
    const row = {
      id: "same-id", direction: "inbound", channel: "email", sender: "a@example.test", recipient: "b@example.test",
      subject: "Assistant message", status: "received", created_at: "2026-11-13T12:00:00Z",
    };
    const one = assistantInboxMessages([row], "project-a")[0]!;
    const two = assistantInboxMessages([row], "project-b")[0]!;
    expect(one.key).toBe("assistant:project-a:same-id");
    expect(one.key).not.toBe(two.key);
  });

  it("sorts by available timestamps", () => {
    expect(
      sortUnifiedInboxMessages([
        { key: "old", createdAt: "2026-11-12T00:00:00Z" },
        { key: "new", createdAt: "2026-11-13T00:00:00Z" },
      ] as ReturnType<typeof assistantInboxMessages>).map((item) => item.key)
    ).toEqual(["new", "old"]);
  });
});
