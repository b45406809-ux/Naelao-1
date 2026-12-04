import { afterEach, describe, expect, it, vi } from "vitest";
import { createClient } from "@naelao/client-sdk";

describe("client SDK bot and chat aliases", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("uses public bot/chat routes, encodes identifiers, and retains response aliases", async () => {
    const requests: Array<{ method: string; url: string; body?: string }> = [];
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      requests.push({ method: init?.method ?? "GET", url: String(input), body: init?.body as string | undefined });
      return Response.json({ data: { id: "bot / one", bot_id: "bot / one", project_id: "bot / one", chat_id: "chat?one", thread_id: "chat?one" } });
    }));
    const client = createClient({ baseUrl: "https://api.example.test", jwt: "test-token" });

    const bot = await client.bots.get("space / one", "bot / one", { view: "summary" });
    const update = await client.bots.update("space / one", "bot / one", { name: "Support" });
    const chats = await client.chats.list("space / one", "bot / one", { limit: 5 });
    const chat = await client.chats.get("space / one", "bot / one", "chat?one");

    expect(bot).toMatchObject({ data: { id: "bot / one", bot_id: "bot / one", project_id: "bot / one" } });
    expect(update).toMatchObject({ data: { bot_id: "bot / one" } });
    expect(chats).toMatchObject({ data: { chat_id: "chat?one", thread_id: "chat?one" } });
    expect(chat).toMatchObject({ data: { chat_id: "chat?one", thread_id: "chat?one" } });
    expect(requests.map(({ method, url }) => [method, url.replace("https://api.example.test", "")])).toEqual([
      ["GET", "/v1/spaces/space%20%2F%20one/bots/bot%20%2F%20one?view=summary"],
      ["PATCH", "/v1/spaces/space%20%2F%20one/bots/bot%20%2F%20one"],
      ["GET", "/v1/spaces/space%20%2F%20one/bots/bot%20%2F%20one/chats?limit=5"],
      ["GET", "/v1/spaces/space%20%2F%20one/bots/bot%20%2F%20one/chats/chat%3Fone"],
    ]);
    expect(JSON.parse(requests[1]!.body!)).toEqual({ name: "Support" });
    expect(requests.every(({ body }) => body === undefined || body === JSON.stringify({ name: "Support" }))).toBe(true);
  });

  it("keeps session APIs available for run lifecycle compatibility", async () => {
    const fetchMock = vi.fn(async () => Response.json({ data: { id: "session-1", space_id: "space-1", status: "active", created_at: "2026-12-04T00:00:00Z" } }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await createClient({ baseUrl: "https://api.example.test" }).sessions.create("space-1");
    expect(result).toMatchObject({ data: { id: "session-1", status: "active" } });
    expect(fetchMock).toHaveBeenCalledWith("https://api.example.test/v1/spaces/space-1/sessions", expect.objectContaining({ method: "POST" }));
  });
});
