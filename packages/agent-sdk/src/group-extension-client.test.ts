import { describe, expect, it, vi } from "vitest";
import { createGroupExtensionClient, type GroupExtensionInvocationContext } from "./group-extension-client.js";

const context: GroupExtensionInvocationContext = {
  tenant_id: "tenant", space_id: "space", group_thread_id: "group", session_id: "session", bot_id: "bot",
  installation_id: "install", extension_id: "ext_group", installation_generation: 1, role: "guest",
  accepted_preset: "read_only", capability: "group.post",
};

describe("group extension client", () => {
  it("exposes only host-bound group operations and rejects invalid or oversized posts before dispatch", async () => {
    const host = { read: vi.fn(async (_stepKey: string) => []), post: vi.fn(async (stepKey: string, content: string) => ({ id: "m1", session_id: "session", role: "assistant" as const, content, created_at: stepKey })),
      members: vi.fn(async () => []) };
    const group = createGroupExtensionClient(host);

    await group.read("read-transcript");
    await group.post("post-reply", "hello group");
    await group.members("list-members");
    expect(host.read).toHaveBeenCalledOnce();
    expect(host.read).toHaveBeenCalledWith("read-transcript");
    expect(host.post).toHaveBeenCalledWith("post-reply", "hello group");
    expect(host.members).toHaveBeenCalledOnce();
    expect(Object.keys(group).sort()).toEqual(["members", "post", "read"]);
    expect(context).not.toHaveProperty("owner_user_id");

    expect(() => group.read("bad key")).toThrow("group_step_key_invalid");
    expect(() => group.post("post-empty", "   ")).toThrow("group_message_content_required");
    expect(() => group.post("post-too-large", "x".repeat(1_000_001))).toThrow("group_message_too_large");
    expect(host.post).toHaveBeenCalledTimes(1);
  });
});
