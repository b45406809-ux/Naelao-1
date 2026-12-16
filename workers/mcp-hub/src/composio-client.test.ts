// D11.M3.1 / D11.8.11: one Composio client module. The tool-call and tool-listing functions that the router
// used to keep inline now live in composio.ts with the connect and execute functions. Recorded v3 response
// shapes replay through the same module, and per-user connected accounts are derived on the server.
import { afterEach, describe, expect, it, vi } from "vitest";
import { composioListTools, composioToolCall, personalComposioUserId, spaceComposioUserId } from "./composio.js";

afterEach(() => vi.unstubAllGlobals());

function recorded(routes: Record<string, () => Response>) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, ...(init ? { init } : {}) });
    const key = Object.keys(routes).find(k => url.includes(k));
    if (!key) throw new Error(`unrecorded_request:${url}`);
    return routes[key]!();
  }));
  return calls;
}

describe("Composio tool call (recorded v3 shapes)", () => {
  it("returns the data of a successful execution and sends the platform key only to Composio", async () => {
    const calls = recorded({ "/tools/execute/": () => Response.json({ successful: true, data: { id: "msg-1" }, error: null }) });
    const result = await composioToolCall("ca_1", "GMAIL_LIST_MESSAGES", { max: 1 }, "key-1");
    expect(result).toEqual({ result: { id: "msg-1" } });
    expect(calls[0]!.url).toBe("https://backend.composio.dev/api/v3/tools/execute/GMAIL_LIST_MESSAGES");
    expect((calls[0]!.init!.headers as Record<string, string>)["x-api-key"]).toBe("key-1");
    expect(JSON.parse(String(calls[0]!.init!.body))).toEqual({ connected_account_id: "ca_1", arguments: { max: 1 } });
  });

  it("treats successful:false as a tool error even when HTTP is 200", async () => {
    recorded({ "/tools/execute/": () => Response.json({ successful: false, data: {}, error: null }) });
    expect(await composioToolCall("ca_1", "NOTION_CREATE_PAGE", {}, "key-1")).toEqual({ error: "Composio reported the tool call as unsuccessful" });
  });

  it("reports an upstream error status with a bounded excerpt", async () => {
    recorded({ "/tools/execute/": () => new Response("upstream exploded", { status: 500 }) });
    const result = await composioToolCall("ca_1", "GMAIL_LIST_MESSAGES", {}, "key-1");
    expect(result.error).toBe("Composio returned 500: upstream exploded");
  });

  it("fails closed on an oversized or non-JSON success body", async () => {
    recorded({ "/tools/execute/": () => new Response("not json", { status: 200 }) });
    expect(await composioToolCall("ca_1", "X", {}, "k")).toEqual({ error: "Composio returned an invalid or oversized response" });
  });
});

describe("Composio tool listing", () => {
  it("resolves the toolkit of the connected account, then lists that toolkit's tools", async () => {
    const calls = recorded({
      "/connected_accounts/ca_9": () => Response.json({ toolkit: { slug: "gmail" } }),
      "/tools?toolkit_slug=gmail": () => Response.json({ items: [{ slug: "GMAIL_LIST_MESSAGES" }] }),
    });
    const listed = await composioListTools("ca_9", "key-1");
    expect(listed).toEqual({ tools: [{ slug: "GMAIL_LIST_MESSAGES" }] });
    expect(calls.map(c => c.url)).toEqual([
      "https://backend.composio.dev/api/v3/connected_accounts/ca_9",
      "https://backend.composio.dev/api/v3/tools?toolkit_slug=gmail&limit=100",
    ]);
  });

  it("returns no tools when the account is unknown", async () => {
    recorded({ "/connected_accounts/ca_0": () => new Response(null, { status: 404 }) });
    expect(await composioListTools("ca_0", "key-1")).toEqual({ tools: [] });
  });
});

describe("per-user connected accounts (D11.M3.1)", () => {
  it("derives the personal owner from the Space and the caller, never from a client value", () => {
    expect(personalComposioUserId("space-a", "user-1")).toBe("naelao-user:space-a:user-1");
    expect(spaceComposioUserId("space-a")).toBe("naelao-space:space-a");
  });

  it("refuses to derive a personal owner without a caller", () => {
    expect(() => personalComposioUserId("space-a", "")).toThrow("composio_caller_required");
  });
});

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
