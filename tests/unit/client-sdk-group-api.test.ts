import { afterEach, describe, expect, it, vi } from "vitest";
import { createClient } from "@naelao/client-sdk";

describe("client SDK group helpers", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("reads and posts through the bot-authorized chat and its linked session", async () => {
    const calls: Array<{ method: string; path: string }> = [];
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      calls.push({ method: init?.method ?? "GET", path: `${url.pathname}${url.search}` });
      if (url.pathname.endsWith("/chats/chat-1")) return Response.json({ data: { id: "chat-1", chat_id: "chat-1", session_id: "session-1" } });
      if (url.pathname.endsWith("/messages") && init?.method === "POST") return Response.json({ data: { id: "message-2", session_id: "session-1", role: "user", content: "hello", created_at: "now" } });
      return Response.json({ data: [{ id: "message-1", session_id: "session-1", role: "assistant", content: "welcome", created_at: "now" }] });
    }));
    const client = createClient({ baseUrl: "https://api.example.test" });

    const read = await client.group.read("space-1", "bot-1", "chat-1");
    const post = await client.group.post("space-1", "bot-1", "chat-1", "hello");

    expect(read).toMatchObject({ data: { chat: { chat_id: "chat-1" }, messages: [{ id: "message-1" }] } });
    expect(post).toMatchObject({ data: { id: "message-2", content: "hello" } });
    expect(calls).toEqual([
      { method: "GET", path: "/v1/spaces/space-1/bots/bot-1/chats/chat-1" },
      { method: "GET", path: "/v1/spaces/space-1/sessions/session-1/messages" },
      { method: "GET", path: "/v1/spaces/space-1/bots/bot-1/chats/chat-1" },
      { method: "POST", path: "/v1/spaces/space-1/sessions/session-1/messages" },
    ]);
  });

  it("returns a minimized group roster and blocks posting to chats without a linked session", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input));
      calls.push(url.pathname);
      if (url.pathname.endsWith("/members")) return Response.json({ data: [
        { member_bot_id: "bot-1", bot_owner_user_id: "private-user", role: "host", status: "accepted", accepted_preset: "full" },
        { member_bot_id: "bad", role: "unknown", status: "accepted" },
      ], count: 2 });
      return Response.json({ data: { id: "chat-2", session_id: null } });
    }));
    const client = createClient({ baseUrl: "https://api.example.test" });

    const members = await client.group.members("space-1", "chat-1");
    const post = await client.group.post("space-1", "bot-1", "chat-2", "must not send");

    expect(members).toEqual({ data: [{ bot_id: "bot-1", role: "host", status: "accepted", accepted_preset: "full", accepted_target: null }] });
    expect("error" in post && post.status).toBe(409);
    expect(calls).toEqual([
      "/v1/spaces/space-1/groups/chat-1/members",
      "/v1/spaces/space-1/bots/bot-1/chats/chat-2",
    ]);
  });
});
