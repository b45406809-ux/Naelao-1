import { describe, expect, it, vi } from "vitest";
import { replyInSharedProject, type SharedReplyPorts } from "./shared-reply.js";

// P24.07: the reply reads only the shared chat, is paid by the asker, and is dropped if access changed meanwhile.
function setup(options: { quota?: number; changed?: boolean; denied?: boolean } = {}) {
  const calls: Array<{ path: string; body: Record<string, any> | null; user: string | null }> = [];
  let authorizations = 0;
  const record = async (request: Request) => {
    const path = new URL(request.url).pathname;
    calls.push({ path, body: request.method === "POST" ? await request.json() as Record<string, any> : null, user: request.headers.get("x-naelao-user-id") });
    return path;
  };
  const ports: SharedReplyPorts = {
    secret: "test", apiKey: "key",
    spaces: async (request) => {
      const path = await record(request);
      if (path.endsWith("/run-authority")) {
        if (options.denied) return Response.json({ error_code: "not_found" }, { status: 404 });
        const revision = options.changed && ++authorizations > 1 ? 3 : 2;
        return Response.json({ session_id: "s1", authority_revision: 1, membership: { id: "m1", revision },
          performer: { acting_bot_id: "bot1", agent_id: "a1", bot_owner_id: "bob", name: "Bit", instructions: "plan launches" } });
      }
      return request.method === "GET" ? Response.json({ data: [{ role: "user", content: "when do we ship?" }] }) : Response.json({ id: "msg" }, { status: 201 });
    },
    billing: async (request) => {
      const path = await record(request);
      return path.endsWith("/reserve") && options.quota ? Response.json({}, { status: options.quota }) : Response.json({});
    },
    fetcher: vi.fn(async () => Response.json({ choices: [{ message: { content: "Friday." } }], usage: { prompt_tokens: 40, completion_tokens: 3 } })) as never,
  };
  const ask = () => replyInSharedProject(ports, { tenantId: "t", spaceId: "sp", projectId: "p", userId: "alex", botId: "bot1", threadId: "th" });
  return { ask, calls, ports };
}
const paths = (calls: Array<{ path: string }>) => calls.map((call) => call.path.split("/").pop());

describe("a bot's reply in a shared Project", () => {
  it("charges the asker, reads the chat as that member and keeps the reply as the bot", async () => {
    const f = setup();
    expect(await f.ask()).toMatchObject({ status: 201, body: { text: "Friday.", bot_id: "bot1" } });
    expect(paths(f.calls)).toEqual(["run-authority", "messages", "reserve", "settle", "run-authority", "messages"]);
    expect(f.calls[1]!.user).toBe("alex");
    expect(f.calls[2]!.body).toMatchObject({ payer_user_id: "alex", originator_user_id: "alex", chat_id: "s1", project_id: "p" });
    expect(f.calls[5]!.user).toBeNull();
    expect(f.calls[5]!.body).toMatchObject({ role: "assistant", content: "Friday.", agent_id: "a1", metadata: { bot_name: "Bit" } });
  });

  it("does nothing for someone who is not a member", async () => {
    const f = setup({ denied: true });
    expect((await f.ask()).status).toBe(404);
    expect(paths(f.calls)).toEqual(["run-authority"]);
    expect(f.ports.fetcher).not.toHaveBeenCalled();
  });

  it("makes no model call when the plan has no room", async () => {
    const f = setup({ quota: 402 });
    expect(await f.ask()).toMatchObject({ status: 402, body: { error_code: "quota_exceeded" } });
    expect(f.ports.fetcher).not.toHaveBeenCalled();
  });

  it("charges but does not post when the bot's access changed while it was writing", async () => {
    const f = setup({ changed: true });
    expect(await f.ask()).toMatchObject({ status: 409, body: { error_code: "access_changed" } });
    expect(paths(f.calls)).toEqual(["run-authority", "messages", "reserve", "settle", "run-authority"]);
  });
});
