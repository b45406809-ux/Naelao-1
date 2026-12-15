import { describe, expect, it } from "vitest";
import { SpaceDO } from "./SpaceDO.js";

function fixture(options: { groupOwner?: string; accepted?: boolean; groupThread?: boolean } = {}) {
  const session = { id: "session-1", space_id: "space-1", tenant_id: "tenant-1", end_user_id: "customer-1",
    status: "active", metadata: "{}", created_at: "now", updated_at: "now" };
  const sql = { exec(query: string, ...args: unknown[]) {
    if (query.includes("FROM sessions WHERE id")) return { toArray: () => args[0] === session.id ? [session] : [] };
    if (query.includes("SELECT id, project_id, thread_tier, created_by, client_encrypted FROM threads WHERE session_id"))
      return { toArray: () => args[0] === session.id ? [{ id: options.groupThread ? "group-1" : "thread-1", project_id: options.groupThread ? "host-bot" : "project-1", thread_tier: "tier_2_task", created_by: null, client_encrypted: 0 }] : [] };
    if (query.includes("SELECT id FROM threads WHERE session_id=?"))
      return { toArray: () => options.groupThread && args[0] === session.id ? [{ id: "group-1" }] : [] };
    if (query.includes("FROM threads t JOIN bot_group_memberships m"))
      return { toArray: () => options.accepted && args[0] === "group-1" ? [{ space_id: "space-1", host_bot_id: "host-bot", owner_user_id: "host-owner" }] : [] };
    if (query.includes("FROM threads t JOIN bot_group_memberships m"))
      return { toArray: () => options.accepted && args[0] === "group-1" ? [{ space_id: "space-1", host_bot_id: "host-bot", owner_user_id: "host-owner" }] : [] };
    if (query.includes("FROM bot_group_memberships gm JOIN projects p"))
      return { toArray: () => options.accepted && args[1] === options.groupOwner ? [{ space_id: "space-1", bot_owner_user_id: options.groupOwner, project_owner: options.groupOwner }] : [] };
    if (query.includes("SELECT user_id FROM space_members"))
      return { toArray: () => ["host-owner", options.groupOwner].includes(String(args[1])) ? [{ user_id: args[1] }] : [] };
    if (query.includes("SELECT created_by FROM threads WHERE session_id")) return { toArray: () => [] };
    return { toArray: () => [], rowsWritten: 1 };
  } };
  const object = new SpaceDO({ storage: { sql, transactionSync: (fn: () => unknown) => fn(), setAlarm: async () => undefined } } as never,
    { PLATFORM_SECRET: "test-secret" } as never);
  return { object, session };
}

describe("session compaction scope", () => {
  it("returns the canonical linked project without exposing session ownership", async () => {
    const { object } = fixture();
    const response = await object.fetch(new Request("https://space/sessions/session-1/compact-scope", {
      headers: { "x-naelao-user-id": "builder-1" },
    }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ project_id: "project-1", thread_id: "thread-1", private_scratchpad: false });
  });

  it("reports ownership only for a matching end-user identity and hides another customer's session", async () => {
    const { object } = fixture();
    const own = await object.fetch(new Request("https://space/sessions/session-1/compact-scope?end_user_id=customer-1", {
      headers: { "x-naelao-user-id": "customer-1" },
    }));
    expect(await own.json()).toMatchObject({ project_id: "project-1", thread_id: "thread-1", owned_by_caller: true });
    const other = await object.fetch(new Request("https://space/sessions/session-1/compact-scope?end_user_id=customer-2"));
    expect(other.status).toBe(404);
  });

  it("authorizes a shared session only for a live accepted group bot owner, separately from session ownership", async () => {
    const { object } = fixture({ groupOwner: "guest-owner", accepted: true, groupThread: true });
    const accepted = await object.fetch(new Request("https://space/sessions/session-1/compact-scope?end_user_id=guest-owner", {
      headers: { "x-naelao-user-id": "guest-owner" },
    }));
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toMatchObject({ thread_id: "group-1", owned_by_caller: false, group_member_access: true });

    const { object: removedObject } = fixture({ groupOwner: "guest-owner", accepted: false, groupThread: true });
    const removed = await removedObject.fetch(new Request("https://space/sessions/session-1/compact-scope?end_user_id=guest-owner", {
      headers: { "x-naelao-user-id": "guest-owner" },
    }));
    expect(removed.status).toBe(404);
  });

  it("allows accepted group owners to read and post only the shared transcript", async () => {
    const { object } = fixture({ groupOwner: "guest-owner", accepted: true, groupThread: true });
    const headers = { "x-naelao-user-id": "guest-owner", "x-naelao-role": "product_end_user", "content-type": "application/json" };
    const read = await object.fetch(new Request("https://space/sessions/session-1/messages?end_user_id=guest-owner", { headers }));
    const post = await object.fetch(new Request("https://space/sessions/session-1/messages?end_user_id=guest-owner", {
      method: "POST", headers, body: JSON.stringify({ role: "user", content: "Hello group" }),
    }));
    expect(read.status).toBe(200);
    expect(post.status).toBe(201);

    const { object: removedObject } = fixture({ groupOwner: "guest-owner", accepted: false, groupThread: true });
    const removedRead = await removedObject.fetch(new Request("https://space/sessions/session-1/messages?end_user_id=guest-owner", { headers }));
    const removedPost = await removedObject.fetch(new Request("https://space/sessions/session-1/messages?end_user_id=guest-owner", {
      method: "POST", headers, body: JSON.stringify({ role: "user", content: "Must not persist" }),
    }));
    expect(removedRead.status).toBe(404);
    expect(removedPost.status).toBe(404);
  });

  it("keeps connector settings and transcript deletion owner-only for accepted group owners", async () => {
    const { object } = fixture({ groupOwner: "guest-owner", accepted: true, groupThread: true });
    const connector = await object.fetch(new Request(
      "https://space/sessions/session-1/connector-mode?end_user_id=guest-owner",
      { headers: { "x-naelao-user-id": "guest-owner" } },
    ));
    const deletion = await object.fetch(new Request(
      "https://space/sessions/session-1/messages?end_user_id=guest-owner&from=message-1",
      { method: "DELETE", headers: { "x-naelao-user-id": "guest-owner" } },
    ));
    expect(connector.status).toBe(404);
    expect(deletion.status).toBe(404);
  });

  it("applies session ownership to state and connector subroutes, not just transcript APIs", async () => {
    const { object } = fixture();
    const foreignRead = await object.fetch(new Request(
      "https://space/sessions/session-1/connector-mode?end_user_id=customer-2"
    ));
    expect(foreignRead.status).toBe(404);
    expect(await foreignRead.json()).toMatchObject({ error_code: "not_found", message: "Session not found" });

    const foreignWrite = await object.fetch(new Request(
      "https://space/sessions/session-1/state?end_user_id=customer-2",
      { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ context: { altered: true } }) }
    ));
    expect(foreignWrite.status).toBe(404);
    expect(await foreignWrite.json()).toMatchObject({ error_code: "not_found", message: "Session not found" });

    const ownerRead = await object.fetch(new Request(
      "https://space/sessions/session-1/connector-mode?end_user_id=customer-1"
    ));
    expect(ownerRead.status).toBe(200);
    expect(await ownerRead.json()).toEqual({ modes: {} });
  });
});
