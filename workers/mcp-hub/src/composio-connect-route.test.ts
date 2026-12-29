import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => vi.unstubAllGlobals());

describe("connect route owner derivation (D11.M3.1)", () => {
  it("uses the signed-in member as the connected-account owner and ignores a client-supplied user_id", async () => {
    const { mintInternalToken } = await import("@naelao/http");
    const worker = (await import("./index.js")).default;
    const linkBodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith("/connected_accounts/link")) {
        linkBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return Response.json({ redirect_url: "https://composio.example/auth" });
      }
      throw new Error("unexpected_fetch");
    }));
    const env = {
      ENVIRONMENT: "test", PLATFORM_SECRET: "secret", COMPOSIO_API_KEY: "platform-key",
      PLATFORM_DB: { prepare: () => ({ bind: () => ({ first: async () => ({ active: 1 }), all: async () => ({ results: [] }) }) }) },
    } as never;
    const response = await worker.fetch!(new Request("https://mcp/connectors/composio/connect", {
      method: "POST",
      headers: {
        "content-type": "application/json", "x-naelao-tenant-id": "tenant-a", "x-naelao-space-id": "space-a",
        "x-naelao-user-id": "user-1", "x-naelao-internal-token": await mintInternalToken("secret", "tenant-a"),
      },
      body: JSON.stringify({ auth_config_id: "auth-1", user_id: "user-b", callback_url: "https://app.example/cb" }),
    }), env, {} as ExecutionContext);
    expect(response.status).toBe(200);
    expect(linkBodies).toEqual([expect.objectContaining({ user_id: "naelao-user:space-a:user-1" })]);
  });
});
