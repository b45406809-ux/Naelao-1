import { describe, expect, it, vi } from "vitest";
import { signJwt } from "@naelao/auth";
import { app, PRODUCT_END_USER_PATH_PATTERNS, type Env } from "./index";

describe("public bot collection and detail aliases (P6.3)", () => {
  it("rewrites list and detail aliases to the existing project handlers", async () => {
    const secret = "bot-route-alias-test-secret";
    const seen: Array<{ method: string; url: string; body: string }> = [];
    const spacesFetch = vi.fn(async (request: Request) => {
      seen.push({ method: request.method, url: `${new URL(request.url).pathname}${new URL(request.url).search}`, body: request.method === "GET" ? "" : await request.text() });
      return Response.json({ reached: "spaces" });
    });
    const token = await signJwt({ sub: "owner-1", tid: "tenant-1", email: "owner@example.test", role: "owner", scopes: [] }, secret);
    const PLATFORM_DB = { prepare: () => ({ bind: () => ({ first: async () => ({ status: "active", reseller_status: "active" }) }) }) } as unknown as D1Database;
    const env = { ENVIRONMENT: "test", JWT_SECRET: secret, PLATFORM_SECRET: secret, PLATFORM_DB,
      SPACES_WORKER: { fetch: spacesFetch }, AGENTS_WORKER: { fetch: vi.fn() } } as unknown as Env;
    const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };

    expect((await app.request("/v1/spaces/space-1/bots?include_subspaces=1", { headers }, env)).status).toBe(200);
    expect((await app.request("/v1/spaces/space-1/bots/bot-1?view=summary", {
      method: "PATCH", headers, body: JSON.stringify({ name: "Renamed bot" }),
    }, env)).status).toBe(200);

    expect(seen).toEqual([
      { method: "GET", url: "/spaces/space-1/projects?include_subspaces=1", body: "" },
      { method: "PATCH", url: "/spaces/space-1/projects/bot-1?view=summary", body: JSON.stringify({ name: "Renamed bot" }) },
    ]);
  });

  it("rewrites only read-only workspace list and file paths", async () => {
    const secret = "bot-route-workspace-alias-test-secret";
    const seen: Array<{ method: string; path: string }> = [];
    const spacesFetch = vi.fn(async (request: Request) => {
      seen.push({ method: request.method, path: new URL(request.url).pathname + new URL(request.url).search });
      return Response.json({ reached: "spaces" });
    });
    const token = await signJwt({ sub: "owner-1", tid: "tenant-1", email: "owner@example.test", role: "owner", scopes: [] }, secret);
    const PLATFORM_DB = { prepare: () => ({ bind: () => ({ first: async () => ({ status: "active", reseller_status: "active" }) }) }) } as unknown as D1Database;
    const env = { ENVIRONMENT: "test", JWT_SECRET: secret, PLATFORM_SECRET: secret, PLATFORM_DB,
      SPACES_WORKER: { fetch: spacesFetch }, AGENTS_WORKER: { fetch: vi.fn() } } as unknown as Env;
    const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };

    expect((await app.request("/v1/spaces/space-1/bots/bot-1/workspace/files?limit=20", { headers }, env)).status).toBe(200);
    expect((await app.request("/v1/spaces/space-1/bots/bot-1/workspace/files/src/main.ts", { headers }, env)).status).toBe(200);
    expect((await app.request("/v1/spaces/space-1/bots/bot-1/workspace/files/src/main.ts", {
      method: "POST", headers, body: JSON.stringify({ content: "must not be written through this alias" }),
    }, env)).status).toBe(200);

    expect(seen).toEqual([
      { method: "GET", path: "/spaces/space-1/projects/bot-1/workspace/files?limit=20" },
      { method: "GET", path: "/spaces/space-1/projects/bot-1/workspace/files/src/main.ts" },
      { method: "POST", path: "/spaces/space-1/bots/bot-1/workspace/files/src/main.ts" },
    ]);
  });

  it("allows only the exact bot collection and detail paths for Product sessions", () => {
    const allowed = ["/spaces/space-1/bots", "/spaces/space-1/bots/bot-1"];
    for (const path of allowed) expect(PRODUCT_END_USER_PATH_PATTERNS.some(pattern => pattern.test(path)), path).toBe(true);
    const denied = ["/spaces/space-1/bots/", "/spaces/space-1/bots/bot-1/members", "/spaces/space-1/bots/bot-1/spend"];
    for (const path of denied) expect(PRODUCT_END_USER_PATH_PATTERNS.some(pattern => pattern.test(path)), path).toBe(false);
  });

  it("allows only workspace file reads and does not expose repair or migration paths", () => {
    const allowed = [
      "/spaces/space-1/bots/bot-1/workspace/files",
      "/spaces/space-1/bots/bot-1/workspace/files/src/main.ts",
      "/spaces/space-1/bots/bot-1/workspace/files/folder with spaces/notes.md",
    ];
    for (const path of allowed) expect(PRODUCT_END_USER_PATH_PATTERNS.some(pattern => pattern.test(path)), path).toBe(true);
    const denied = [
      "/spaces/space-1/bots/bot-1/workspace/migrate",
      "/spaces/space-1/bots/bot-1/workspace/repair",
      "/spaces/space-1/bots/bot-1/workspace/files/",
    ];
    for (const path of denied) expect(PRODUCT_END_USER_PATH_PATTERNS.some(pattern => pattern.test(path)), path).toBe(false);
  });

  it("pins bot chat listings to the path bot and adds additive chat vocabulary", async () => {
    const secret = "bot-chat-list-alias-test-secret";
    const seen: Array<{ method: string; url: string }> = [];
    const spacesFetch = vi.fn(async (request: Request) => {
      seen.push({ method: request.method, url: `${new URL(request.url).pathname}${new URL(request.url).search}` });
      return Response.json({ data: [
        { id: "owner-chat", project_id: "bot-1", title: "Private chat" },
        { id: "group-chat", project_id: "host-bot", group_host_bot_id: "host-bot", title: "Group chat" },
      ], count: 2 });
    });
    const token = await signJwt({ sub: "owner-1", tid: "tenant-1", email: "owner@example.test", role: "owner", scopes: [] }, secret);
    const PLATFORM_DB = { prepare: () => ({ bind: () => ({ first: async () => ({ status: "active", reseller_status: "active" }) }) }) } as unknown as D1Database;
    const env = { ENVIRONMENT: "test", JWT_SECRET: secret, PLATFORM_SECRET: secret, PLATFORM_DB,
      SPACES_WORKER: { fetch: spacesFetch }, AGENTS_WORKER: { fetch: vi.fn() } } as unknown as Env;
    const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };

    const response = await app.request("/v1/spaces/space-1/bots/bot-1/chats?project_id=other-bot&limit=5", { headers }, env);
    expect(response.status).toBe(200);
    expect(seen).toEqual([{ method: "GET", url: "/spaces/space-1/threads?project_id=bot-1&limit=5&bot_chat=true" }]);
    const body = await response.json() as { data: Array<Record<string, unknown>>; count: number };
    expect(body.count).toBe(2);
    expect(body.data).toEqual([
      { id: "owner-chat", chat_id: "owner-chat", project_id: "bot-1", bot_id: "bot-1", title: "Private chat" },
      { id: "group-chat", chat_id: "group-chat", project_id: "host-bot", group_host_bot_id: "host-bot", bot_id: "host-bot", title: "Group chat" },
    ]);
  });

  it("allows exact bot chat collection and detail paths without opening nested bot routes", () => {
    expect(PRODUCT_END_USER_PATH_PATTERNS.some(pattern => pattern.test("/spaces/space-1/bots/bot-1/chats"))).toBe(true);
    expect(PRODUCT_END_USER_PATH_PATTERNS.some(pattern => pattern.test("/spaces/space-1/bots/bot-1/chats/chat-1"))).toBe(true);
    expect(PRODUCT_END_USER_PATH_PATTERNS.some(pattern => pattern.test("/spaces/space-1/bots/bot-1/chats/chat-1/messages"))).toBe(false);
  });

  it("pins bot chat detail aliases to their path, preserves backend 404, and adds chat vocabulary", async () => {
    const secret = "bot-chat-detail-alias-test-secret";
    const seen: string[] = [];
    const spacesFetch = vi.fn(async (request: Request) => {
      seen.push(`${new URL(request.url).pathname}${new URL(request.url).search}`);
      return Response.json({ id: "chat-1", project_id: "host-bot", group_host_bot_id: "host-bot" });
    });
    const token = await signJwt({ sub: "owner-1", tid: "tenant-1", email: "owner@example.test", role: "owner", scopes: [] }, secret);
    const PLATFORM_DB = { prepare: () => ({ bind: () => ({ first: async () => ({ status: "active", reseller_status: "active" }) }) }) } as unknown as D1Database;
    const env = { ENVIRONMENT: "test", JWT_SECRET: secret, PLATFORM_SECRET: secret, PLATFORM_DB,
      SPACES_WORKER: { fetch: spacesFetch }, AGENTS_WORKER: { fetch: vi.fn() } } as unknown as Env;
    const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };

    const response = await app.request("/v1/spaces/space-1/bots/bot-1/chats/chat-1?bot_id=attacker&viewer_id=attacker", { headers }, env);
    expect(response.status).toBe(200);
    expect(seen).toHaveLength(1);
    const forwarded = new URL(`http://router${seen[0]}`);
    expect(forwarded.pathname).toBe("/spaces/space-1/threads/chat-1");
    expect(forwarded.searchParams.get("bot_id")).toBe("bot-1");
    expect(forwarded.searchParams.get("bot_chat")).toBe("true");
    expect(forwarded.searchParams.has("viewer_id")).toBe(false);
    expect(await response.json()).toMatchObject({ id: "chat-1", chat_id: "chat-1", bot_id: "host-bot" });
    const write = await app.request("/v1/spaces/space-1/bots/bot-1/chats/chat-1", { method: "PATCH", headers, body: "{}" }, env);
    expect(write.status).toBe(405);
    expect(seen).toHaveLength(1);
  });
});
