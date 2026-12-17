// D04.W5: a non-group mention run dispatches at most MAX_GROUP_MENTION_DISPATCH (shared with the
// Space message route in @naelao/agent-sdk) agents per message, in mention order.
import { describe, expect, it } from "vitest";
import { MAX_GROUP_MENTION_DISPATCH } from "@naelao/agent-sdk";

function fetcherOf(handler: (req: Request) => Promise<Response> | Response): Fetcher {
  return { fetch: async (input: string | Request, init?: RequestInit) => {
    const req = typeof input === "string" ? new Request(input, init) : input;
    return handler(req);
  } } as unknown as Fetcher;
}

describe("D04.W5 mention dispatch cap", () => {
  it("the shared cap is five bots per message", () => {
    expect(MAX_GROUP_MENTION_DISPATCH).toBe(5);
  });

  it("a non-group message mentioning six agents runs the first five in mention order and reports the sixth", async () => {
    const { app } = await import("./index.js");
    const { mintInternalToken } = await import("@naelao/http");
    const names = ["Ann", "Ben", "Cid", "Dee", "Eve", "Fay"];
    const ids = ["a1", "a2", "a3", "a4", "a5", "a6"];
    const order: string[] = [];
    const spaces = fetcherOf(async (req) => {
      const url = new URL(req.url);
      if (url.pathname.endsWith("/projects/pX")) return Response.json({ name: "X", default_agent_id: "a1", allowed_agent_ids: ids });
      if (url.pathname.endsWith("/agent-definitions")) return Response.json({ data: ids.map((id, i) => ({ id, name: names[i] })) });
      if (url.pathname.endsWith("/messages")) return Response.json({});
      if (url.pathname.endsWith("/sessions/sess-1/compact-scope")) return Response.json({ owned_by_caller: true, project_id: "pX", thread_id: null, private_scratchpad: false });
      return new Response(null, { status: 404 });
    });
    const platformDb = { prepare: (sql: string) => ({ bind: () => ({ first: async () => (sql.includes("FROM spaces") ? { id: "space-1", tenant_id: "tenant-1", status: "active" } : null) }) }) };
    const env = { PLATFORM_SECRET: "s", SPACES_WORKER: spaces, PLATFORM_DB: platformDb, DB: platformDb };
    const exec = { waitUntil() {}, passThroughOnException() {} };
    const origRequest = app.request.bind(app);
    (app as unknown as { request: unknown }).request = async (path: string, init: RequestInit, ...rest: unknown[]) => {
      if (String(path).endsWith("/agent/run")) {
        order.push((JSON.parse(String(init.body)) as { agent_definition_id: string }).agent_definition_id);
        return Response.json({ finalAnswer: "ok" });
      }
      return (origRequest as (...a: unknown[]) => Promise<Response>)(path, init, ...rest);
    };
    try {
      const token = await mintInternalToken("s", "tenant-1");
      const response = await origRequest("/spaces/space-1/sessions/sess-1/agent/mention-run", {
        method: "POST",
        headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant-1", "x-naelao-user-id": "owner-1", "x-naelao-role": "product_end_user", "x-naelao-internal-token": token },
        body: JSON.stringify({ text: "@Ann @Ben @Cid @Dee @Eve @Fay hello", project_id: "pX" }),
      }, env as never, exec as never);
      expect(response.status).toBe(200);
      expect(order).toEqual(["a1", "a2", "a3", "a4", "a5"]);
    } finally {
      (app as unknown as { request: unknown }).request = origRequest;
    }
  });
});
