import { describe, expect, it, vi } from "vitest";
import { createGroupExtensionClient, type GroupExtensionInvocationContext } from "./group-extension-client.js";

const context: GroupExtensionInvocationContext = {
  tenant_id: "tenant", space_id: "space", group_thread_id: "group", session_id: "session", bot_id: "bot",
  installation_id: "install", extension_id: "ext_group", installation_generation: 1, role: "guest",
  accepted_preset: "read_only", capability: "group.post",
};

describe("group extension client", () => {
  it("exposes only host-bound group operations and rejects invalid or oversized posts before dispatch", async () => {
    const host = { read: vi.fn(async () => []), post: vi.fn(async (content: string) => ({ id: "m1", session_id: "session", role: "user" as const, content, created_at: "now" })),
      members: vi.fn(async () => []) };
    const group = createGroupExtensionClient(host);

    await group.read();
    await group.post("hello group");
    await group.members();
    expect(host.read).toHaveBeenCalledOnce();
    expect(host.post).toHaveBeenCalledWith("hello group");
    expect(host.members).toHaveBeenCalledOnce();
    expect(Object.keys(group).sort()).toEqual(["members", "post", "read"]);
    expect(context).not.toHaveProperty("owner_user_id");

    expect(() => group.post("   ")).toThrow("group_message_content_required");
    expect(() => group.post("x".repeat(1_000_001))).toThrow("group_message_too_large");
    expect(host.post).toHaveBeenCalledTimes(1);
  });
});
