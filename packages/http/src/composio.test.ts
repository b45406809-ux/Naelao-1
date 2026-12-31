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
    expect(calls.at(-1)!.url).toBe("https://backend.composio.dev/api/v3/tools/execute/GMAIL_LIST_MESSAGES");
    expect((calls.at(-1)!.init!.headers as Record<string, string>)["x-api-key"]).toBe("key-1");
    expect(JSON.parse(String(calls.at(-1)!.init!.body))).toEqual({ connected_account_id: "ca_1", arguments: { max: 1 } });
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


describe("a tool call", () => {
  it("is sent once with the connection's own user id, and a refusal reports Composio's slug", async () => {
    const bodies: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes("/connected_accounts/")) return Response.json({ user_id: "naelao-space:s1" });
      bodies.push(String(init?.body));
      return Response.json({ error: { slug: "ActionExecute_Refused", message: "private words" } }, { status: 400 });
    }));
    const result = await composioToolCall("ca_1", "GMAIL_SEND_EMAIL", { user_id: "someone-else" }, "k");
    expect(bodies).toHaveLength(1);
    expect(JSON.parse(bodies[0]!).user_id).toBe("naelao-space:s1");
    expect(result.code).toBe("400 ActionExecute_Refused");
    vi.unstubAllGlobals();
  });
});
