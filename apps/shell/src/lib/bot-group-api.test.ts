import { afterEach, expect, it, vi } from "vitest";
import { createBotGroup } from "./api";

afterEach(() => vi.unstubAllGlobals());

it("sends the explicit host-pool opt-in when creating a bot group", async () => {
  const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify({ thread: { id: "thread-a" }, host_bot_id: "bot-a" }), {
    status: 200, headers: { "content-type": "application/json" },
  }));
  vi.stubGlobal("fetch", fetchMock);

  await createBotGroup("space-a", { sessionToken: "session", endUserId: "owner-a" }, {
    hostBotId: "bot-a", title: "Launch crew", poolEnabled: true,
  });

  const [url, init] = fetchMock.mock.calls[0] ?? [];
  expect(url).toBe("http://localhost:8787/v1/spaces/space-a/groups");
  expect(init).toEqual(expect.objectContaining({
    method: "POST",
    body: JSON.stringify({ host_bot_id: "bot-a", title: "Launch crew", group_pool_enabled: true }),
  }));
});

it("does not enable the host pool unless the caller opted in", async () => {
  const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify({ thread: { id: "thread-a" }, host_bot_id: "bot-a" }), {
    status: 200, headers: { "content-type": "application/json" },
  }));
  vi.stubGlobal("fetch", fetchMock);

  await createBotGroup("space-a", { sessionToken: "session", endUserId: "owner-a" }, { hostBotId: "bot-a" });

  const [, init] = fetchMock.mock.calls[0] ?? [];
  expect(JSON.parse(String(init?.body))).toEqual({ host_bot_id: "bot-a" });
});
